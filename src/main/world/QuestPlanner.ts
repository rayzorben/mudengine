/**
 * The quest planner: the realm's quests with their items' sources joined on,
 * the order a step's items are best fetched in, one step of a plan priced
 * from the one before (its way there planned by the navigation engine), and
 * where to go and kill for an item.
 *
 * It reads the router's searches, the catalogue's rows and the rooms
 * (`PlannerRooms`), each through the narrowest part it calls, and never the
 * graph that composes it (todo 712). `WorldGraph` keeps a one-line delegation
 * per public method. See `mudengine-world` › `parts/quests.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { droppersPerHour, pickRing } from './dropRing';
import { residentClockSeconds, roomClockSeconds } from './itemRarity';
import {
  earlierHandover,
  itemsBrought,
  packHolds,
  planAct,
  routesOf,
  stepRoll,
  type PlanItem,
  type PlanPlace,
  type PlanSnag,
  type PlanSource,
  type PlanStep
} from '../../shared/quests';
import type { Quest, QuestErrand, QuestSource, QuestStep } from '../../shared/quests';
import { asQuestOpenings } from '../../shared/questOpenings';
import {
  asRoomReference,
  counterIn,
  hazardAvoided,
  hazardFor,
  packWith,
  roomId,
  wardsCarried,
  type Dropper,
  type DropSources,
  type RoomId,
  type Route,
  type RouteHazard,
  type RouteStep,
  type WorldRoom
} from '../../shared/world';
import type { Catalogue } from './Catalogue';
import { handoverSource } from './navigation/sources';
import type { PlannerRooms } from './PlannerRooms';
import { plan, leg, type PlanRealm } from './navigation/plan';
import { tour } from './navigation/tour';
import { passagesOn } from './navigation/passages';
import type { Router, Traveller } from './Router';
import {
  fetchAct,
  plannedFetches,
  planRefusalsWords,
  type FetchStep,
  type NavigationOracle,
  type Plan,
  type PlannedFetch
} from '../../shared/navigation';

/** What the planner asks the router: a way, and the sweeps an order or a ring is priced on. */
type PlannerRouter = Pick<Router, 'route' | 'roomSpells' | 'sweepTo' | 'withinSteps'>;

/** What one step's ways are planned from and with, for the helpers that buy and open them. */
interface Opening {
  from: RoomId;
  carrying: readonly number[] | null;
  supplies: readonly number[];
  traveller: Traveller;
  lap: Traveller;
  inHand: readonly number[];
  odds: NavigationOracle;
}

/** Who a step's items are gathered for: how many, and the copies already in the pack. */
export interface StepParty {
  size: number;
  carried(name: string): number;
}

/** What the planner reads of the realm's rows. */
type PlannerCatalogue = Pick<
  Catalogue,
  | 'dropsOf'
  | 'everyItem'
  | 'item'
  | 'itemsCasting'
  | 'mob'
  | 'shop'
  | 'sourcesOf'
  | 'spellById'
  | 'stockedBy'
  | 'stoppersOf'
  | 'summonersOf'
  | 'supply'
>;

export class QuestPlanner {
  /** The realm's quests, out of the header. See `indexQuests.ts`. */
  private readonly questBook: readonly Quest[];
  /**
   * The book with the item and room joins applied, computed on first ask.
   *
   * Null rather than empty for *not yet computed*: a realm that scripts no
   * quests joins to an empty array, and the two must not be the same state or
   * the join would run again on every mount of the card.
   */
  private questsJoined: Quest[] | null = null;
  /** Every room, by `map/room`: the table the router reads, held rather than asked for. */
  private readonly rooms: ReadonlyMap<RoomId, WorldRoom>;
  /** `sellableStoppers` by level, computed on first ask. */
  private readonly sellable = new Map<number | null, readonly number[]>();

  constructor(
    private readonly router: PlannerRouter,
    private readonly catalogue: PlannerCatalogue,
    private readonly index: PlannerRooms,
    /** What the navigation engine reads of the realm, for a step's way there. */
    private readonly navigable: PlanRealm,
    quests: unknown
  ) {
    this.rooms = index.roomsById;
    this.questBook = this.loadQuests(quests);
  }

  /**
   * The realm's quests, out of the header. Present from v24 on.
   *
   * Read back defensively rather than trusted: this file is on the player's
   * own disk and may have been converted by any build, so a shape that is not
   * a quest is dropped rather than handed to a card that would then render
   * `undefined`. The same reading every index in the catalogue does.
   */
  private loadQuests(raw: unknown): Quest[] {
    const quests: Quest[] = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      const name = String(record['name'] ?? '').trim();
      const steps = Array.isArray(record['steps']) ? (record['steps'] as Quest['steps']) : [];
      // A quest with no steps is a counter nothing advances, which is not a
      // quest anybody can do.
      if (!Number.isInteger(id) || name.length === 0 || steps.length === 0) continue;
      const opens = asQuestOpenings(record['opens']);
      quests.push({ id, name, steps, ...(opens.length === 0 ? {} : { opens }) });
    }
    return quests;
  }

  /**
   * Every quest this realm scripts, with what the realm knows about its items
   * and its rooms joined on.
   *
   * Empty for a realm converted before v24 and for one that scripts none —
   * which the card says out loud rather than drawing an empty book.
   *
   * ## Why the join is here and not in the world file
   *
   * `indexQuests` names every item a step demands, and stops there: a quest
   * item is not in `neededItems`, so `indexItems` never gives most of them
   * `shops` or `mobs`. Both halves of the answer are nonetheless already on
   * disk — the shop index stocks ids, and 538 monsters name what they drop —
   * so this is a **join between two indexes the file already holds**, not a
   * third copy of either. Writing it into the header would bump the realm
   * format, invalidate every converted realm on every player's disk, and leave
   * two records of one fact to keep in step.
   *
   * It answers 29 of the shipped realm's 79 item requirements — 24 on a
   * monster and 7 in a shop. The rest name the item and say nothing, which is
   * the refusal `localMap` already makes about a key with no known source.
   *
   * Computed once and held: the book does not change while a realm is loaded,
   * and the card asks for it on every mount.
   */
  quests(): readonly Quest[] {
    this.questsJoined ??= this.questBook.map((quest) => ({
      ...quest,
      steps: quest.steps.map((step) => this.joinStep(step)),
      ...(quest.opens === undefined
        ? {}
        : { opens: quest.opens.map((way) => ({ ...way, ...this.placeOf(way.room) })) })
    }));
    return this.questsJoined;
  }

  /**
   * A room's own name, as `place`. A room the realm no longer has keeps its
   * address and gains no name, rather than being dropped: the address is
   * still what the realm said.
   */
  private placeOf(room: string): { place?: string } {
    const at = asRoomReference(room);
    const name = at === null ? undefined : this.rooms.get(roomId(at.map, at.room))?.name;
    return name !== undefined && name.length > 0 ? { place: name } : {};
  }

  /**
   * One step, with its room named and its items' sources looked up.
   *
   * The step is copied rather than written through: `questBook` is what the
   * file said, and a join that mutated it would make a second call see its own
   * previous answer as the realm's.
   */
  private joinStep(step: QuestStep): QuestStep {
    const joined: QuestStep = {
      ...step,
      ...(step.room === undefined ? {} : this.placeOf(step.room))
    };
    const sources: QuestSource[] = [];
    for (const [id, name] of this.itemsDemanded(step)) {
      const known = this.catalogue.item(id);
      /*
       * Both directions here too, and for the same reason as the monsters:
       * `WorldItem.shops` is filled only for an item `indexItems` was asked
       * for and is capped at six, while the shop index stocks ids outright.
       * A shop named by either is a shop that sells it.
       */
      const shops = new Set(known?.shops ?? []);
      for (const shop of this.catalogue.stockedBy(id)) shops.add(shop);
      /*
       * Both directions, because they cover different items. `WorldItem.mobs`
       * exists only for an item `indexItems` was asked for; the drop lists on
       * the monsters name items by name and cover the rest — which is most of
       * a quest's items. A name the realm gave the step and a name a monster
       * drops are the same string in the same table, so the match is exact
       * rather than fuzzy.
       */
      const mobs = new Set(known?.mobs ?? []);
      if (name !== undefined) for (const mob of this.catalogue.dropsOf(name)) mobs.add(mob);
      /*
       * And the third answer — format 39, the one the two indexes above could
       * not give. A quest component is handed over by a script, not stocked
       * and not on a drop list, so `acid gland`, `unfertilized eggs` and
       * `double-terminated quartz` were three of the four things PhoenixQuest
       * asks for with nothing at all said about where to get them.
       */
      const from = known === undefined ? [] : (this.index.placingHandovers(known).from ?? []);
      if (shops.size === 0 && mobs.size === 0 && from.length === 0) continue;
      const source: QuestSource = { id };
      if (shops.size > 0) source.shops = [...shops];
      if (mobs.size > 0) source.mobs = [...mobs];
      if (from.length > 0) source.from = from;
      sources.push(source);
    }
    if (sources.length > 0) joined.sources = sources;
    return joined;
  }

  /**
   * Every item a step demands, by id, with the name the step gave it.
   *
   * The gates and `takes` overlap almost entirely — a step that consumes an
   * item states `checkitem` beside its `takeitem` — so they are merged here
   * rather than looked up twice. A `lack` gate is deliberately included: *not
   * carrying this* is still a sentence about an item, and knowing where the
   * thing comes from is how somebody avoids picking it up.
   */
  private itemsDemanded(step: QuestStep): Map<number, string | undefined> {
    const wanted = new Map<number, string | undefined>();
    // The step's own, and every route's: a class's route routinely asks for a
    // different thing, and an item placed on one route and not the others is
    // still an item somebody has to go and find.
    for (const way of routesOf(step)) {
      for (const gate of way.needs) {
        if (gate.kind !== 'carry' && gate.kind !== 'lack') continue;
        if (!wanted.has(gate.item) || wanted.get(gate.item) === undefined) {
          wanted.set(gate.item, gate.name);
        }
      }
      for (const item of way.takes) {
        if (!wanted.has(item.id) || wanted.get(item.id) === undefined) {
          wanted.set(item.id, item.name);
        }
      }
    }
    return wanted;
  }

  /**
   * The order a step's several items are best fetched in — todo 01.
   *
   * A step that demands four things states them in the order its own opcodes
   * happen to run, and that is nobody's walk: PhoenixQuest asks for an acid
   * gland, unfertilized eggs, a double-terminated quartz and cave roots, and
   * the realm puts them in four rooms with nothing to do with that list. So
   * this answers the question the list was standing in for — *where do I go
   * first* — as the shortest walk from where the character is standing,
   * through one place for each item, and back to the step's own room.
   *
   * **Exact, not greedy.** Nearest-first is wrong in the ordinary case and
   * wrong in a way nobody can see: it takes the near thing whose neighbour is
   * a long way back. So every order of the items is weighed, over every place
   * each can be got (`errandPlaces`), which is a travelling salesman's path
   * and is solved as one — a subset-and-last table, exponential in the items
   * and bounded by `errandItems` at twice the largest step either shipped
   * world holds.
   *
   * **Chosen in the router's units and reported in moves**, which is
   * `Router.scatterMoves`' rule one card across: the order has to price the
   * lair, the hazard and the door this character cannot force, or it would
   * send somebody through the short way that kills them; the reader wants the
   * number of times they press a direction. The two sweeps carry both.
   *
   * **A plan, not a reading.** It is solved from where the character stood
   * when the card asked, and `QuestErrand.from` says which room that was: it
   * is not re-solved on every step, because the sweeps cost tens of
   * milliseconds each on the thread the socket is on.
   */
  errand(step: QuestStep, from: RoomId, traveller: Traveller): QuestErrand | null {
    const here = this.rooms.get(from);
    if (here === undefined) return null;
    const brought = itemsBrought(step);
    // One thing to fetch is a list and not a walk, and the card draws it the
    // way it always did: there is nothing here for this to add.
    if (brought.length < 2) return null;

    const answer: QuestErrand = {
      block: step.block,
      from,
      ...(here.name.trim().length > 0 ? { fromPlace: here.name } : {}),
      legs: [],
      moves: 0,
      left: []
    };
    const { errandItems, errandPlaces } = tuning().world;

    /*
     * Where each of them can be got, as rooms rather than as the names the
     * card prints. An item the realm places nowhere is not a leg of anything
     * and is never given a position in the walk — the same refusal the card
     * already makes about where it comes from, carried through to the order.
     */
    const placed: Array<{ id: number; name?: string; rooms: RoomId[] }> = [];
    for (const item of brought) {
      const rooms = this.errandRooms(step, item.id);
      const named = item.name === undefined ? {} : { name: item.name };
      if (rooms.length === 0) answer.left.push({ id: item.id, ...named, why: 'unplaced' });
      else placed.push({ id: item.id, ...named, rooms });
    }
    // Fewer than two places to go is not an order, and saying so would be
    // noise on a card that already names where the one of them is.
    if (placed.length < 2) return null;
    if (placed.length > errandItems) {
      return { ...answer, refusal: t('cards.quests.errand.tooMany', { items: placed.length }) };
    }

    const end =
      step.room !== undefined && this.rooms.has(step.room as RoomId) ? (step.room as RoomId) : null;
    // Chosen in the router's units, so the order prices the lair and the door; reported in moves.
    const order = tour(
      this.router,
      from,
      {
        things: placed.map((item) => item.rooms),
        places: errandPlaces,
        exact: errandItems,
        end,
        by: 'cost'
      },
      traveller
    );
    const named = (item: (typeof placed)[number]) => ({
      id: item.id,
      ...(item.name === undefined ? {} : { name: item.name })
    });
    for (const thing of order?.unreached ?? []) {
      answer.left.push({ ...named(placed[thing]!), why: 'unreachable' });
    }
    if (order === null || order.stops.length === 0) {
      return { ...answer, refusal: t('cards.quests.errand.noWay') };
    }
    for (const stop of order.stops) {
      answer.legs.push({
        item: named(placed[stop.thing]!),
        ...this.errandLeg(stop.room),
        moves: stop.moves
      });
    }
    /*
     * And the way back, where the step names a room and the walk can close on
     * it. A one-way exit is a real thing in this realm — the Rancid Sewer's
     * outflow is one — so the last leg is simply absent where the errand
     * cannot get home from the last thing it picks up, which is what the card
     * reads to decide whether to draw it.
     */
    if (end !== null && order.home !== null) {
      answer.legs.push({ ...this.errandLeg(end), moves: order.home });
    }
    answer.moves = answer.legs.reduce((total, leg) => total + leg.moves, 0);
    return answer;
  }

  /** One leg's address, with the room's own name where the realm has one. */
  private errandLeg(room: RoomId): { room: string; place?: string } {
    const name = this.rooms.get(room)?.name.trim() ?? '';
    return { room, ...(name.length > 0 ? { place: name } : {}) };
  }

  /**
   * Every room the realm places one of a step's items in, as addresses.
   *
   * The three answers `QuestSource` already carries, turned from names into
   * places: a handover states its own room, a monster's is `mobPlaces` and a
   * shop's is `shopPlace` — including a shop name in fourteen rooms, because
   * every one of them sells the thing and the walk is free to pick whichever
   * it passes. A room the realm no longer holds is dropped rather than
   * planned to.
   */
  private errandRooms(step: QuestStep, id: number): RoomId[] {
    const source = step.sources?.find((known) => known.id === id);
    if (source === undefined) return [];
    const rooms = new Set<RoomId>();
    for (const handover of source.from ?? []) {
      if (handover.room !== undefined) rooms.add(handover.room as RoomId);
    }
    for (const who of source.mobs ?? []) {
      const mob = this.catalogue.mob(who);
      if (mob === undefined) continue;
      for (const spawn of this.index.mobPlaces(mob)?.spawns ?? []) {
        for (const at of spawn.rooms) rooms.add(roomId(at.map, at.room));
      }
    }
    for (const name of source.shops ?? []) {
      const place = this.index.shopPlace(name);
      if (place === undefined) continue;
      if (place.at === 'one') rooms.add(roomId(place.map, place.room));
      else for (const at of place.rooms) rooms.add(roomId(at.map, at.room));
    }
    return [...rooms].filter((room) => this.rooms.has(room));
  }

  /**
   * One step of a plan, from the room the step before it ends in: what it
   * gathers and how, where it happens, and whether the way there exists
   * (`QuestPlan`, `mudengine-world` › *A plan is steps, and each is priced from
   * the one before*).
   *
   * One step and not the chain, on purpose: a route is an A* per leg (up to
   * 300ms on Paradigm), so the session paces the chain across the event loop
   * between steps rather than holding the socket's thread for the lot. The
   * traveller is handed in with the counters the character *will* hold at this
   * step, which is what opens the ability-gated exits the realm writes on the
   * way into a chain's later rooms.
   */
  planStep(
    quest: Quest,
    step: QuestStep,
    from: RoomId | null,
    carrying: readonly number[] | null,
    traveller: Traveller,
    odds: NavigationOracle,
    supplies: readonly number[] = [],
    lap: Traveller = traveller,
    party: StepParty | null = null
  ): PlanStep {
    const at = this.planPlace(step.room);
    const index = quest.steps.indexOf(step);
    const brought = itemsBrought(step);
    let own = brought.map((item) => {
      const to = at?.room ?? null;
      const row = this.planItem(quest, index, item, from, to, carrying, traveller, lap);
      if (party === null) return row;
      return this.forParty(row, party, () =>
        this.sourceOf(quest, index, item, from, to, traveller, lap)
      );
    });
    const snags: PlanSnag[] = unplacedSnags(own);
    // What the way wants, gathered before anything the step itself wants:
    // every walk this step makes leaves from `from`, and the hunts leave first.
    const bought: PlanItem[] = [];
    // And the keys the way to the step's room wants, where the navigation
    // engine gets them, gathered after the step's own items.
    const keys: PlanItem[] = [];
    // The keys a hunt's way fetches first, by the row hunted, and the ones
    // still in the pack after it, which every later way is planned holding.
    const huntKeys = new Map<number, PlanItem[]>();
    const kept: number[] = [];
    let reachable: boolean | null = null;
    let moves: number | undefined;
    if (from !== null && at !== undefined && this.rooms.has(from) && this.rooms.has(at.room)) {
      /*
       * Priced as if what is in hand were used — the pack, and what earlier
       * legs of this plan bought — which is the premise the plan's own rows
       * state (`Route.carrying` makes the same one). Without it the desert is
       * a wall and the leg's figure is the way round, drawn beside a chip
       * that says the way through is safe (review, 2026-09-21).
       */
      const inHand = [...(carrying ?? []), ...supplies];
      /*
       * The ways this step walks, in the order the run walks them: out to
       * each monster it hunts, each from where the last hunt ends, then the
       * leg from there to the act. A hunt is the errand's loop, planned on
       * the lap's traveller, so it is read on `lap` — the shortest way,
       * straight through the desert — never on the plan's, which prices a
       * way round it and buys nothing for the way the run takes (review,
       * 2026-09-21; `mudengine-automation` › *A quest's plan is carried*).
       */
      const hunts: Route[] = [];
      const keeping = (who: Traveller): Traveller =>
        kept.length === 0 ? who : { ...who, keys: [...new Set([...(who.keys ?? []), ...kept])] };
      /*
       * A room spell that moves the character is a wall, so a way only a
       * stopper opens is never met by the buying below: such a hunt or leg is
       * planned again holding what the counters sell, and read once more
       * holding only what the step bought (the saracen fortress, whose back
       * way down from the desert opens to a waterskin, 2026-11-30).
       */
      const opening: Opening = { from, carrying, supplies, traveller, lap, inHand, odds };
      const extra = this.sellableStoppers(traveller.level).filter((id) => !inHand.includes(id));
      let cursor: RoomId = from;
      for (const [k, item] of own.entries()) {
        if (item.source.how !== 'kill' || item.source.at === undefined) continue;
        const to = item.source.at.room as RoomId;
        if (!this.rooms.has(to)) continue;
        const hunter = this.quietened(keeping(lap), inHand);
        const way = this.huntLeg(odds, cursor, to, hunter);
        const keyed =
          way.blocked && way.unlocks !== undefined
            ? this.keyedHunt(odds, cursor, to, hunter, carrying)
            : null;
        if (keyed !== null) {
          huntKeys.set(k, keyed.keys);
          snags.push(...unplacedSnags(keyed.keys));
          kept.push(...keyed.kept);
          hunts.push(...keyed.ways);
          cursor = to;
          continue;
        }
        const ask = { quest, index, item: brought[k]! };
        const round =
          way.blocked && extra.length > 0
            ? this.openedHunt(ask, cursor, at.room, extra, opening)
            : null;
        if (way.blocked && round === null) {
          snags.push({ kind: 'unreachable', reason: way.reason ?? '' });
          continue;
        }
        if (round !== null) {
          own = own.map((each, j) => (j === k ? { ...each, source: round.source } : each));
        }
        hunts.push(round?.way ?? way);
        cursor = round?.to ?? to;
      }
      // The stoppers are bought below, at the counter least off the first casting room (`supplyFor`).
      const towards = (stoppers: readonly number[]): Plan =>
        plan(
          this.navigable,
          odds,
          cursor,
          at.room,
          this.quietened(keeping(traveller), stoppers),
          {},
          {
            stoppers: false
          }
        );
      const plain = towards(inHand);
      // Walled, read holding what the counters sell, then holding only what that way buys.
      const leaning =
        plain.kind === 'refused' && extra.length > 0 ? towards([...inHand, ...extra]) : null;
      const wanted =
        leaning?.kind === 'plan'
          ? this.waySupplies([...hunts, ...walksOf(leaning)], opening).map((item) => item.id)
          : [];
      const opened = wanted.length > 0 ? towards([...inHand, ...wanted]) : null;
      const first = opened?.kind === 'plan' ? opened : plain;
      if (first.kind === 'refused') {
        reachable = false;
        snags.push({ kind: 'unreachable', reason: planRefusalsWords(first.refusals, t) });
      } else {
        reachable = true;
        let made = first;
        let ways = walksOf(made);
        /*
         * What the ways meet that nothing in hand stops is bought here, once
         * each — two spells the same raft stops are one raft — at the counter
         * least off the way to the *first room casting it*, since a counter
         * the route passes beyond the desert prices at nothing and is no use
         * in it. Then the leg is priced again carrying what was bought, and
         * what that way meets is named but not bought for: one more search,
         * never a chase.
         */
        bought.push(...this.waySupplies([...hunts, ...ways], opening));
        const spent = bought.map((item) => item.id);
        if (spent.length > 0) {
          const again = towards([...inHand, ...spent]);
          if (again.kind === 'plan') {
            made = again;
            ways = walksOf(made);
          }
        }
        keys.push(...this.fetchedItems(made, carrying));
        snags.push(...unplacedSnags(keys));
        /*
         * Every hazard the router still names is one the pack does not stop:
         * `hazardAvoided` has already silenced the ones it does. A spell that
         * only summons is a lair by another name and not a thing the walk has
         * to survive, so it is not a snag. The rest are named with what
         * settles them, once each across the hunts and the leg, with the most
         * rooms any one way crosses; a timed passage on any of them is named.
         */
        const named = new Map<number, Extract<PlanSnag, { kind: 'hazard' }>>();
        for (const way of [...hunts, ...ways]) {
          for (const hazard of way.hazards ?? []) {
            if (!this.worthNaming(hazard)) continue;
            const seen = named.get(hazard.id);
            if (seen !== undefined) {
              seen.rooms = Math.max(seen.rooms, hazard.rooms);
              continue;
            }
            const safeWith = this.stopperOf(hazard.id, traveller.level, carrying, [
              ...supplies,
              ...spent
            ]);
            const snag: Extract<PlanSnag, { kind: 'hazard' }> = {
              kind: 'hazard',
              spell: hazard.spell,
              rooms: hazard.rooms,
              unread: hazard.unread,
              moves: hazard.relocates,
              needs: hazard.needs.map((need) => need.name),
              ...(safeWith === undefined ? {} : { safeWith })
            };
            named.set(hazard.id, snag);
            snags.push(snag);
          }
        }
        const gathered = [...bought, ...keys, ...[...huntKeys.values()].flat()];
        const held = new Set([...inHand, ...gathered.map((item) => item.id)]);
        for (const way of [...hunts, ...ways]) snags.push(...this.corridorsAlong(way.steps, held));
        // The step is every way it walks and the way out to each counter and
        // back: a figure that left the hunt out, or the tavern's three
        // hundred rooms, would be a plan nobody could keep to. What the fight
        // itself costs is not a number of moves.
        moves = 0;
        for (const way of [...hunts, ...ways]) moves += way.steps.length;
        for (const item of [...bought, ...own]) {
          if (item.source.how === 'buy' && item.source.detour !== undefined)
            moves += item.source.detour;
        }
      }
    }
    // The keys after the step's own items: the run hunts those from `from`
    // first, and the way the keys open is planned from where the hunts end.
    // A hunt's keys go before the row hunted, since its way wants them, less
    // any a row above already gathers. A key a hunt spent is listed again
    // where the leg to the act wants it.
    const above = new Set(bought.map((item) => item.id));
    const hunted = own.flatMap((item, k) => {
      const first = (huntKeys.get(k) ?? []).filter((key) => !above.has(key.id));
      above.add(item.id);
      return [...first, item];
    });
    const listed = new Set([...bought, ...own].map((item) => item.id));
    const items = [...bought, ...hunted, ...keys.filter((key) => !listed.has(key.id))];
    const roll = stepRoll(step);
    return {
      block: step.block,
      ...(step.to === undefined ? {} : { to: step.to }),
      act: planAct(step),
      items,
      ...(at === undefined ? {} : { at }),
      reachable,
      ...(moves === undefined ? {} : { moves }),
      snags,
      ...(roll === null ? {} : { roll })
    };
  }

  /** The keys a plan fetches, each as a row, in the plan's order. */
  private fetchedItems(made: Plan, carrying: readonly number[] | null): PlanItem[] {
    return plannedFetches(made).map((planned) => this.fetchedItem(planned, carrying));
  }

  /** A key the way to a step wants, fetched where the navigation engine plans it. */
  private fetchedItem({ step }: PlannedFetch, carrying: readonly number[] | null): PlanItem {
    return {
      id: step.item.id,
      name: step.item.name,
      held: packHolds(carrying, step.item.id),
      hand: false,
      source: this.fetchSource(step)
    };
  }

  /**
   * Where the plan gets a key, as a quest plan's row says it: a counter the
   * realm no longer lists is unplaced, and a summoned dropper's row names the
   * summoner, whose death in that room is what the run does.
   */
  private fetchSource(step: FetchStep): PlanSource {
    const place = this.planPlace(step.room);
    const at = place === undefined ? {} : { at: place };
    const act = fetchAct(step);
    switch (act.kind) {
      case 'buy': {
        const room = this.rooms.get(step.room);
        const counter =
          room === undefined ? undefined : counterIn(room, (shop) => this.catalogue.shop(shop));
        return counter === undefined
          ? { how: 'unplaced' }
          : { how: 'buy', shops: [counter.shop], ...at };
      }
      case 'say':
        return { how: 'said', say: act.say, ...at };
      case 'kill':
        return { how: 'kill', mob: act.summoner ?? act.dropper, ...at };
      default: {
        const never: never = act;
        return never;
      }
    }
  }

  /** A room the realm names, with its name where the graph holds it. */
  private planPlace(room: string | undefined): PlanPlace | undefined {
    if (room === undefined) return undefined;
    const name = this.rooms.get(room as RoomId)?.name.trim();
    return name === undefined || name.length === 0 ? { room } : { room, place: name };
  }

  /**
   * Whether a hazard the router names is one the plan should: a spell that
   * does something the reader would want to survive — a figure, a chain that
   * could not be read, a teleport. Read off the spell's own facts and never
   * off `RouteHazard.share`, which is null for *unknown health* as well as
   * for *no figure*, and non-null for a summons the session prices as a
   * discouragement (review, 2026-09-21: the swamp's summons on every leg, and
   * the river dropped before the first status line).
   */
  private worthNaming(hazard: RouteHazard): boolean {
    // A passage the way in opens is the route's own entry for what
    // `corridorsAlong` names on the plan; naming it here would say it twice.
    // What one wants worn, the engine fetches (`Fetching`).
    if (hazard.corridor !== undefined) return false;
    const facts = this.catalogue.spellById(hazard.id)?.hazard;
    if (facts === undefined) return true;
    return facts.damage !== undefined || facts.unread === true || facts.relocates === true;
  }

  /**
   * The traveller holding `stoppers` — `Router.holding`'s wrapper, over both
   * halves of what stops a spell (the item the script names and the item
   * whose use casts the spell it names). A spell they stop whole is priced at
   * nothing; one they stop part of is priced with them in the pack, so
   * desert spell 2's teleports come off for the sunstone wristband and its summons
   * stay. One answer per spell, kept for the search's thousands of asks.
   */
  private quietened(traveller: Traveller, stoppers: readonly number[]): Traveller {
    const priced = traveller.hazard;
    if (priced === undefined || stoppers.length === 0) return traveller;
    const settled = new Map<number, 'whole' | 'part' | 'none'>();
    const stopped = (spell: number): 'whole' | 'part' | 'none' => {
      const known = settled.get(spell);
      if (known !== undefined) return known;
      const stated = this.catalogue.spellById(spell)?.hazard;
      const hazard = stated === undefined ? null : hazardFor(stated, traveller);
      const wardsUp =
        hazard === null
          ? []
          : wardsCarried(hazard, stoppers, (ward) => this.catalogue.itemsCasting(ward));
      const answer =
        hazard !== null && hazardAvoided(hazard, stoppers, wardsUp)
          ? 'whole'
          : this.catalogue
                .stoppersOf(spell, traveller.level)
                .some((item) => stoppers.includes(item.id))
            ? 'part'
            : 'none';
      settled.set(spell, answer);
      return answer;
    };
    return {
      ...traveller,
      hazard: (room, carrying) => {
        const answer = room.spell === undefined ? 'none' : stopped(room.spell);
        if (answer === 'whole') return null;
        if (answer === 'none') return priced(room, carrying);
        // Items only: a ward an item's use casts is counted whole or not at all.
        return priced(room, packWith(carrying, traveller.keys, stoppers));
      }
    };
  }

  /**
   * Every item a counter sells that stops part of a room's own spell for a
   * character of this level, once each: what a way a room spell walls is
   * planned holding, so the step buys the one the way meets. The waterskin
   * against desert spell 2, whose rooms teleport and are walls without it.
   */
  private sellableStoppers(level: number | null | undefined): readonly number[] {
    const kept = this.sellable.get(level ?? null);
    if (kept !== undefined) return kept;
    const found = new Set<number>();
    for (const spell of this.router.roomSpells().keys()) {
      for (const item of this.catalogue.stoppersOf(spell, level)) {
        if (this.index.itemSources(item.id).some((source) => source.kind === 'buy'))
          found.add(item.id);
      }
    }
    const sold = [...found];
    this.sellable.set(level ?? null, sold);
    return sold;
  }

  /**
   * A hunt every way to which is walled, planned again holding the stoppers
   * a counter sells that the pack lacks (`extra`): the place picked afresh on
   * that traveller, then the way there read holding only what it buys
   * (`waySupplies`), which the step then buys. Null where that opens nothing.
   */
  private openedHunt(
    ask: { quest: Quest; index: number; item: { id: number; name?: string; hand: boolean } },
    cursor: RoomId,
    to: RoomId | null,
    extra: readonly number[],
    opening: Opening
  ): { source: PlanSource; to: RoomId; way: Route } | null {
    const { quest, index, item } = ask;
    const { from, traveller, lap, inHand, odds } = opening;
    const open = this.quietened(lap, [...inHand, ...extra]);
    const source = this.sourceOf(quest, index, item, from, to, traveller, open);
    const there = source.how === 'kill' ? (source.at?.room as RoomId) : undefined;
    if (there === undefined || !this.rooms.has(there)) return null;
    const leaning = this.huntLeg(odds, cursor, there, open);
    if (leaning.blocked) return null;
    const wanted = this.waySupplies([leaning], opening).map((supply) => supply.id);
    const way = this.huntLeg(odds, cursor, there, this.quietened(lap, [...inHand, ...wanted]));
    return way.blocked ? null : { source, to: there, way };
  }

  /**
   * What these ways meet that nothing in hand stops, bought once each (two
   * spells the same raft stops are one raft), at the counter least off the
   * way to the first room casting it (`supplyFor`).
   */
  private waySupplies(ways: readonly Route[], opening: Opening): PlanItem[] {
    const { from, carrying, supplies, traveller } = opening;
    const bought: PlanItem[] = [];
    for (const way of ways) {
      for (const hazard of way.hazards ?? []) {
        if (hazard.brief === true || !this.worthNaming(hazard)) continue;
        const had = [...supplies, ...bought.map((item) => item.id)];
        if (this.stopperOf(hazard.id, traveller.level, carrying, had) !== undefined) continue;
        const supply = this.supplyFor(hazard, from, way.steps, carrying, traveller);
        if (supply !== undefined) bought.push(supply);
      }
    }
    return bought;
  }

  /**
   * A hunt's way, fetching no stopper: the step buys what it meets
   * (`supplyFor`), as it does for the leg. Fetched by the engine, the desert
   * wanted a sunstone wristband nobody sells and refused every hunt across it.
   */
  private huntLeg(odds: NavigationOracle, from: RoomId, to: RoomId, traveller: Traveller): Route {
    return leg(this.navigable, odds, from, to, traveller, {}, { stoppers: false });
  }

  /**
   * A hunt whose way wants keys first, planned whole by the engine: its walks
   * in order, each key as a row gathered before the hunt, and the keys still
   * in the pack at the far end (one of a single use that a walk uses is gone).
   * Null where the keys cannot be had. Stock MajorMUD, 2026-12-01: the golden
   * egg is the necromancer's in the Amethyst Cave, behind the gnome
   * alchemist's potion of levitation and the gnome inventor's titanium fork.
   */
  private keyedHunt(
    odds: NavigationOracle,
    from: RoomId,
    to: RoomId,
    traveller: Traveller,
    carrying: readonly number[] | null
  ): { ways: Route[]; keys: PlanItem[]; kept: number[] } | null {
    const made = plan(this.navigable, odds, from, to, traveller, {}, { stoppers: false });
    if (made.kind === 'refused') return null;
    const ways = walksOf(made);
    const keys = this.fetchedItems(made, carrying);
    const spent = new Set(
      ways.flatMap((way) =>
        way.steps.flatMap((step) => (step.invoke?.uses === 1 ? [step.invoke.id] : []))
      )
    );
    const kept = keys.flatMap((key) => (spent.has(key.id) ? [] : [key.id]));
    return { ways, keys, kept };
  }

  /**
   * The name of a stopper already in hand: in the pack, or on a `Get` row of
   * an earlier leg of the same plan. Undefined where the walk would meet the
   * spell with nothing against it — which is what `supplyFor` then answers.
   */
  private stopperOf(
    spell: number,
    level: number | null | undefined,
    carrying: readonly number[] | null,
    supplies: readonly number[]
  ): string | undefined {
    for (const item of this.catalogue.stoppersOf(spell, level)) {
      if (supplies.includes(item.id) || packHolds(carrying, item.id) === true) return item.name;
    }
    return undefined;
  }

  /**
   * The stopper to buy for a leg, as a `Get` row: the engine's choice of
   * item and counter (`PlanRealm.stopperPlace`, least off the way to the
   * first room casting the spell), with how many
   * (`tuning.world.hazardSupplyCount` for a thing that is spent, one for a
   * thing that is not). Undefined where no counter stocks any of them, and
   * the snag then says what it would have taken.
   */
  private supplyFor(
    hazard: RouteHazard,
    from: RoomId,
    steps: readonly RouteStep[],
    carrying: readonly number[] | null,
    traveller: Traveller
  ): PlanItem | undefined {
    const place = this.navigable.stopperPlace(hazard.id, from, steps, traveller);
    if (place === null) return undefined;
    const at = this.planPlace(place.room);
    return {
      id: place.item.id,
      name: place.item.name,
      held: packHolds(carrying, place.item.id),
      hand: false,
      source: {
        how: 'buy',
        shops: [place.shop],
        ...(at === undefined ? {} : { at }),
        detour: place.detour
      },
      ...(place.item.spent ? { count: tuning().world.hazardSupplyCount } : {}),
      stops: hazard.spell
    };
  }

  /**
   * The timed passages a route walks into (`passagesOn`), *holding breath*
   * into *drowning*, said as the passage record says them: the rooms to the
   * furthest way out and the ticks, and `ends` false for a leg that stops
   * inside. One an item in `held` stops is not named.
   */
  private corridorsAlong(steps: readonly RouteStep[], held: ReadonlySet<number>): PlanSnag[] {
    return passagesOn(steps, (room) => this.index.spellOver(room))
      .filter(({ stoppers }) => !(stoppers ?? []).some((item) => held.has(item.id)))
      .map(({ name, rooms, ends, ticks, then }) => ({
        kind: 'corridor',
        spell: name,
        rooms,
        ends,
        ...(ticks === undefined ? {} : { ticks }),
        ...(then === undefined ? {} : { then })
      }));
  }

  /**
   * How one item a step wants is got, cheapest act first: it is in the pack;
   * an earlier step of this chain hands it over, so the plan already has it;
   * a counter sells it, chosen by how far off the road it is (`buyingPlaces`);
   * a script hands it over for a word; a monster drops it, at the first place
   * the realm spawns one. Nothing named is `unplaced`, which the plan says
   * rather than guesses about.
   */
  private planItem(
    quest: Quest,
    index: number,
    item: { id: number; name?: string; hand: boolean },
    from: RoomId | null,
    to: RoomId | null,
    carrying: readonly number[] | null,
    traveller: Traveller,
    lap: Traveller
  ): PlanItem {
    const held = packHolds(carrying, item.id);
    const base = {
      id: item.id,
      ...(item.name === undefined ? {} : { name: item.name }),
      held,
      hand: item.hand
    };
    if (held === true) return { ...base, source: { how: 'carried' } };
    return { ...base, source: this.sourceOf(quest, index, item, from, to, traveller, lap) };
  }

  /**
   * A row every one of a party needs: how many copies a run may gather, and
   * where from, a carried row included while the pack holds fewer than one
   * each. Unchanged where no more can be got: an item the realm keeps one of,
   * an earlier step's, which each member was handed there, or one with no source.
   */
  private forParty(row: PlanItem, party: StepParty, sourceOf: () => PlanSource): PlanItem {
    if (row.name === undefined) return row;
    const copies = Math.min(party.size, this.catalogue.item(row.id)?.limit ?? Infinity);
    if (copies < 2) return row;
    const short = row.source.how === 'carried' && party.carried(row.name) < copies;
    const source = short ? sourceOf() : row.source;
    switch (source.how) {
      case 'buy':
      case 'kill':
        return { ...row, copies, source };
      case 'ask':
      case 'said':
        return source.at === undefined || source.say === undefined
          ? row
          : { ...row, copies, source };
      case 'carried':
        return { ...row, copies };
      case 'earlier':
      case 'unplaced':
        return row;
      default: {
        const never: never = source;
        return never;
      }
    }
  }

  /** Where the realm says an item not in the pack comes from, for one step. */
  private sourceOf(
    quest: Quest,
    index: number,
    item: { id: number; name?: string },
    from: RoomId | null,
    to: RoomId | null,
    traveller: Traveller,
    lap: Traveller
  ): PlanSource {
    const earlier = earlierHandover(quest, index, item.id);
    if (earlier !== null) return { how: 'earlier', rank: earlier };
    const source = quest.steps[index]?.sources?.find((known) => known.id === item.id);
    const shops = source?.shops ?? [];
    if (shops.length > 0) {
      const origin = from ?? to;
      const best =
        origin === null ? undefined : this.index.buyingPlaces(item.id, origin, to, traveller)[0];
      const at = best === undefined ? undefined : this.planPlace(roomId(best.map, best.room));
      return {
        how: 'buy',
        shops,
        ...(at === undefined ? {} : { at }),
        ...(best === undefined ? {} : { detour: best.detour })
      };
    }
    for (const handover of source?.from ?? []) {
      const asks = handoverSource(handover);
      if (asks === null) continue;
      const at = this.planPlace(handover.room);
      const placed = at === undefined ? {} : { at };
      switch (asks.kind) {
        case 'kill':
          return { how: 'kill', mob: asks.monster, ...placed };
        case 'ask':
          return {
            how: 'ask',
            who: asks.who,
            ...(asks.word === undefined ? {} : { say: asks.word }),
            ...placed
          };
        case 'said':
          return { how: 'said', say: asks.word, ...placed };
        default: {
          const never: never = asks;
          return never;
        }
      }
    }
    const who = source?.mobs?.[0];
    if (who !== undefined) {
      const start = this.huntStart(item, who, from, lap);
      return {
        how: 'kill',
        mob: start?.mob ?? who,
        ...(start === undefined ? {} : { at: start.at })
      };
    }
    return { how: 'unplaced' };
  }

  /**
   * Where a hunt for this item would start, and for which dropper: the
   * ring's first stop from where the character stands — `droppingPlaces` on
   * the **lap's** traveller, the errand's own choice priced the errand's own
   * way, so the plan names the room the run will walk to — else the
   * monster's first placement in the realm's order, for a character nobody
   * has placed. Undefined where the realm places none.
   */
  private huntStart(
    item: { id: number; name?: string },
    mob: string,
    from: RoomId | null,
    lap: Traveller
  ): { mob: string; at: PlanPlace } | undefined {
    if (from !== null && this.rooms.has(from)) {
      // The ring the errand asks for (`Errands.itemSources`): the choice depends on it.
      const { maxLoopRooms: rooms, clusterRadius: radius } = tuning().hunting;
      const first = this.droppingPlaces(item, from, lap, { rooms, radius }).lairs[0];
      const at = first === undefined ? undefined : this.planPlace(first.id);
      if (first !== undefined && at !== undefined) return { mob: first.mob, at };
    }
    const known = this.catalogue.mob(mob);
    const spawn =
      known === undefined ? undefined : this.index.mobPlaces(known)?.spawns[0]?.rooms[0];
    const at = spawn === undefined ? undefined : this.planPlace(roomId(spawn.map, spawn.room));
    return at === undefined ? undefined : { mob, at };
  }

  /**
   * Where to go and kill for an item, from one room: the realm's every
   * placement of a dropper, priced from `from` with `Router.sweepTo` — the
   * router's units for the choice, moves for the sentence, a wall walked as the
   * errand solver walks one — and one ring of them, `ring.rooms` at most
   * within `ring.radius` of a placement: the ring that brings a dropper up
   * soonest (`dropRing.ts`). Cheapest-eight-from-here was a march: five maps
   * for an item five monsters drop.
   *
   * Realm-wide, on the index `mobPlaces` reads: the errand's bounded sweep
   * called a raider 88 moves off *nowhere* (2026-09-21; `mudengine-automation`
   * › *A route that needs an item goes and gets it*). The droppers ride along,
   * each with its own placement count, so an empty `lairs` can say which of
   * two it is without welding one dropper's name to another's rooms.
   */
  droppingPlaces(
    item: { id: number; name?: string },
    from: RoomId,
    traveller: Traveller,
    ring: { rooms: number; radius: number }
  ): DropSources {
    // The kills the table lists (`navigation/sources.ts`): where the realm
    // places a dropper, where its group may put it as a player walks in,
    // where a death hands the item over, and, for a dropper
    // the realm places nowhere, where the monster that summons it on dying
    // lives (todo 806). A summons by words is an ask, found by `itemAsks`.
    const kills = this.index
      .itemSources(item.id)
      .flatMap((source) =>
        source.kind === 'kill' && (source.summon === undefined || 'by' in source.summon)
          ? [source]
          : []
      );
    const placedAt = new Map<string, Set<RoomId>>();
    const wanderedAt = new Map<string, Set<RoomId>>();
    for (const kill of kills) {
      if (kill.summon !== undefined || kill.certain === true) continue;
      const rooms = kill.wander === true ? wanderedAt : placedAt;
      rooms.set(kill.monster, (rooms.get(kill.monster) ?? new Set()).add(kill.room));
    }
    // Keyed by the monster's own name, which the table carries; a drop list
    // may spell it otherwise (`Catalogue.mob` reads either).
    const droppers: Dropper[] = this.catalogue.sourcesOf(item).mobs.map((mob) => {
      const own = this.catalogue.mob(mob)?.name ?? mob;
      return {
        mob,
        placed: (placedAt.get(own)?.size ?? 0) + (wanderedAt.get(own)?.size ?? 0)
      };
    });
    const spawns = new Map<RoomId, HuntPlace>();
    const summoned = new Map<RoomId, { room: WorldRoom; mob: string; via: string }>();
    // The rooms a dropper's group only wanders into (`ItemSource.wander`).
    const wandered = new Map<RoomId, HuntPlace>();
    for (const kill of kills) {
      const room = this.index.roomsById.get(kill.room);
      if (room === undefined) continue;
      if (kill.summon === undefined) {
        const into = kill.wander === true ? wandered : spawns;
        if (!into.has(kill.room)) into.set(kill.room, { room, mob: kill.monster });
      } else if ('by' in kill.summon && (placedAt.get(kill.monster)?.size ?? 0) === 0) {
        if (!summoned.has(kill.room)) {
          summoned.set(kill.room, { room, mob: kill.monster, via: kill.summon.by });
        }
      }
    }
    for (const [id, place] of summoned) if (!spawns.has(id)) spawns.set(id, place);
    return { droppers, lairs: this.ringOver(spawns, wandered, from, traveller, ring) };
  }

  /**
   * Where to go and kill any of these monsters, from one room: the ring that
   * brings one of them up soonest, as for a dropper. A weekly quest's `Kill
   * skeleton or zombie or shade` names no item, so the monsters are asked for
   * themselves. `droppers` counts each one's rooms, none for a monster the
   * realm places nowhere or does not have.
   */
  killingPlaces(
    monsters: readonly string[],
    from: RoomId,
    traveller: Traveller,
    ring: { rooms: number; radius: number }
  ): DropSources {
    const spawns = new Map<RoomId, HuntPlace>();
    const wandered = new Map<RoomId, HuntPlace>();
    const droppers = monsters.map((name): Dropper => {
      const mob = this.catalogue.mob(name);
      if (mob === undefined) return { mob: name, placed: 0 };
      const rooms = new Set<RoomId>();
      const place = (into: Map<RoomId, HuntPlace>, room: WorldRoom): void => {
        const id = roomId(room.map, room.room);
        rooms.add(id);
        const already = into.get(id);
        into.set(id, {
          room,
          mob: already?.mob ?? mob.name,
          also: [...(already?.also ?? []), mob.name]
        });
      };
      for (const { room } of this.index.spawnRoomsOf(mob)) place(spawns, room);
      for (const room of this.index.wanderRoomsOf(mob)) place(wandered, room);
      return { mob: mob.name, placed: rooms.size };
    });
    return { droppers, lairs: this.ringOver(spawns, wandered, from, traveller, ring) };
  }

  /**
   * The rooms of one ring to walk, from the realm's placements of what is
   * hunted (`spawns`) and the rooms its group only wanders into.
   */
  private ringOver(
    spawns: ReadonlyMap<RoomId, HuntPlace>,
    wandered: ReadonlyMap<RoomId, HuntPlace>,
    from: RoomId,
    traveller: Traveller,
    ring: { rooms: number; radius: number }
  ): DropSources['lairs'] {
    const places = new Map<RoomId, HuntPlace>([...wandered, ...spawns]);
    if (places.size === 0) return [];
    const priced = [...this.router.sweepTo(from, new Set(places.keys()), traveller)].sort(
      (a, b) => a[1].cost - b[1].cost || a[1].moves - b[1].moves || a[0].localeCompare(b[0])
    );
    // Which of them the hunt walks is `dropRing.ts`'s: the ring that brings a
    // dropper up soonest, by what each room brings up an hour. The clocks are
    // the server's nominal figures; no family or speed reaches here, so a
    // sped-up realm's wait is overstated against the walk.
    const { roomRegenSeconds, greatermudRespawnOffsetSeconds } = tuning().hunting;
    const { lairSeconds } = tuning().rarity;
    const clocks = { lairSeconds, roomRegenSeconds, greatermudRespawnOffsetSeconds };
    const supply = this.catalogue.supply();
    const rowsOf = (mobs: readonly string[]): ReadonlySet<number> =>
      new Set(mobs.flatMap((mob) => this.catalogue.mob(mob)?.ids ?? []));
    return pickRing(
      priced.map(([id, { cost, moves }]) => {
        const place = places.get(id)!;
        const rate = droppersPerHour(
          place.room,
          rowsOf(place.also ?? [place.via ?? place.mob]),
          roomClockSeconds(place.room, null, clocks),
          (monster) => residentClockSeconds(monster, supply, clocks)
        );
        return { id, cost, moves, placed: spawns.has(id), rate };
      }),
      {
        ...ring,
        wallCost: tuning().world.wallCost,
        stepSeconds: tuning().hunting.stepMs / 1000,
        within: (room, steps) => this.router.withinSteps(room, steps, traveller)
      }
    ).map(({ id, moves, placed }) => {
      const place = places.get(id)!;
      return {
        id,
        name: place.room.name,
        mob: place.mob,
        steps: moves,
        ...(place.via === undefined ? {} : { via: place.via }),
        ...(placed ? {} : { wander: true as const })
      };
    });
  }
}

/** One room something hunted turns up in, and which monster it is there. */
interface HuntPlace {
  room: WorldRoom;
  mob: string;
  /** What summons it, where the realm places it nowhere itself. */
  via?: string;
  /** Every monster of those hunted that turns up here, where more than one was asked for. */
  also?: readonly string[];
}

/** A snag for each row the realm places nowhere. */
function unplacedSnags(items: readonly PlanItem[]): PlanSnag[] {
  return items.flatMap((item) =>
    item.source.how === 'unplaced'
      ? [{ kind: 'unplaced' as const, item: item.name ?? `#${item.id}` }]
      : []
  );
}

/** The walks of a plan, in order. */
function walksOf(made: Extract<Plan, { kind: 'plan' }>): Route[] {
  return made.steps.flatMap((step) => (step.kind === 'walk' ? [step.route] : []));
}
