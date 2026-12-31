/**
 * The trips the client walks on request: a fetch from a room (`StashFetch`)
 * and a sale at a counter (`SellTrip`), which only an extension starts, a
 * gear trip (`GearTrip`), which the player starts from the Gear card, a sell
 * run (`SellRun`), started from the Inventory card's Sell face, and a cash run
 * (`CashRun`), a find (`MobFinder`), a listing of every ganghouse shop
 * (`ShopCatalog`) and sorting the ganghouse (`HouseSort`), which the player
 * starts from the palette. The client decides
 * none of them; it walks, searches, takes, buys, sells, banks and says how
 * each ended. One module to the session, so the walk's end, the pack and a
 * death reach every one.
 */
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import type { AutoDeposit } from '../automation/AutoDeposit';
import type { AutoLoot } from '../automation/AutoLoot';
import { CashRun, type CashRunEvents, type CashRunPlanner } from '../automation/CashRun';
import type { ChargeLedger } from '../automation/ItemCharges';
import { GearTrip, type GearTripEvents } from '../automation/GearTrip';
import { HouseSort, type HouseSortEvents, type HouseSortPlanner } from '../automation/HouseSort';
import { MobFinder, type MobFinderEvents, type MobFinderPlanner } from '../automation/MobFinder';
import { SellRun, type SellRunEvents } from '../automation/SellRun';
import { SellTrip, type SellTripEvents } from '../automation/SellTrip';
import {
  ShopCatalog,
  type ShopCatalogEvents,
  type ShopCatalogPlanner
} from '../automation/ShopCatalog';
import type { StashFetch, StashFetchEvents } from '../automation/StashFetch';
import type { SortSwitch } from '../automation/Tasks';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { OutgrownPlannerModules } from './outgrownPlanner';
import { NO_SALE, saleOnTheWay, saleReadsOf, type SaleModules } from './saleOnTheWay';
import type { WorldGraph } from '../world/WorldGraph';
import {
  collectPlanner,
  stashFetchTrip,
  type CollectModules,
  type CollectParts
} from './collectPlanner';
import { planMobFind } from './mobFindPlan';
import { planShopCatalog } from './shopCatalogPlan';
import { houseSortPlace, houseSortWeight, planHouseSort } from './houseSortPlan';
import { houseReportWriter } from './houseReportWriter';
import type { HouseReportSink, SortLoadSink } from '../../shared/belongings';
import type { RereadClaims } from '../../shared/commands';
import type { HouseReport } from '../../shared/houseReport';
import { legPlanner } from './legPlanner';
import { nearestOf } from './placeDesk';
import { wearPlan } from '../../shared/gear';
import { useNegates } from '../../shared/items';
import type { GearBuy } from '../../shared/gearTrip';
import { teaches } from '../../shared/learning';
import type { QuestKeep } from '../../shared/questKeep';
import { counterIn, landsFromAnywhere, roomAddress, roomId, type RoomId } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Walker } from '../automation/Walker';
import type { Travel } from './Travel';
import { ERRAND_LEG } from './Travel';
import { roomNameOf } from './roomName';
import { sellRunPlanner, type SellDeskParts } from './sellDesk';
import type { SessionSink } from './SessionSink';

/** How each card's trip is going, as the session's sink pushes it to the windows. */
export function tripPushes(
  sink: Pick<SessionSink, 'gearTrip' | 'sellRun'>
): Pick<GearTripEvents, 'gearTrip'> & Pick<SellRunEvents, 'sellRun'> {
  return { gearTrip: sink.gearTrip?.bind(sink), sellRun: sink.sellRun?.bind(sink) };
}

export class HostTrips implements SessionModule {
  constructor(
    readonly stash: StashFetch,
    readonly sell: SellTrip,
    readonly gear: GearTrip,
    readonly cash: CashRun,
    readonly find: MobFinder,
    readonly sale: SellRun,
    readonly catalog: ShopCatalog,
    readonly houseSort: HouseSort,
    /** The ganghouse as this character's last sort read it, or null before one. */
    readonly houseReport: () => HouseReport | null
  ) {}

  get busy(): boolean {
    return this.trips.some((trip) => trip.busy);
  }

  /**
   * A trip the player's Stop ends is under way, standing in a room or
   * between two: the transport keeps Stop for it (`Travel.picksUp`). Festus's
   * sort had no Stop while it worked a room (2026-12-06).
   */
  get stoppable(): boolean {
    return this.find.busy || this.catalog.busy || this.houseSort.busy;
  }

  /** The ganghouse sort as the Automations card switches it; `stop` is the player's Stop. */
  sortSwitch(tracker: { readonly current: CharacterState }, stop: () => void): SortSwitch {
    const sort = this.houseSort;
    // Off with no sort running stops nothing: the one Stop would end a lap too.
    const stopSort = (): void => void (sort.busy && stop());
    return { view: () => sort.view, start: () => sort.start(tracker.current), stop: stopSort };
  }

  /** A token that casts negate magic is next (`CashRun.negateDue`). */
  get negateDue(): boolean {
    return this.cash.negateDue;
  }

  /** The player's Stop: a cash run ends with the lap it walks, a find and a catalog with their walk. */
  stop(reason: string): void {
    this.cash.stop();
    this.find.stop(reason);
    this.catalog.stop(reason);
    this.houseSort.stop(reason);
  }

  configure(enabled: boolean): void {
    for (const trip of this.trips) trip.configure(enabled);
  }

  reset(): void {
    for (const trip of this.trips) trip.reset();
  }

  dispose(): void {
    this.cash.dispose();
    this.catalog.dispose();
    this.houseSort.dispose();
  }

  /** A death: wherever any was going is somewhere else now. */
  abandon(): void {
    this.endTrips(t('automation.hostTrip.endedDied'));
    this.find.abandon();
  }

  /**
   * Every trip ends, saying `why`, the find as the player's Stop ends it: a
   * walk back for a member, or this character starting to follow a leader.
   */
  giveUp(why: string): void {
    this.endTrips(why);
    this.find.stop(why);
  }

  private endTrips(why: string): void {
    const { stash, sell, gear, cash, sale, catalog, houseSort } = this;
    for (const trip of [stash, sell, gear, cash, sale, catalog, houseSort]) trip.abandon(why);
  }

  onBlock(block: Block): void {
    this.stash.onBlock(block);
    this.gear.onBlock(block);
    this.cash.onBlock(block);
    this.sale.onBlock(block);
    this.houseSort.onBlock(block);
  }

  onCharacter(state: CharacterState): void {
    for (const trip of this.trips) trip.onCharacter(state);
  }

  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    for (const trip of this.trips) trip.onWalkEnded(arrived, reason, state);
  }

  private get trips(): ReadonlyArray<
    StashFetch | SellTrip | GearTrip | CashRun | MobFinder | SellRun | ShopCatalog | HouseSort
  > {
    const { stash, sell, gear, cash, find, sale, catalog, houseSort } = this;
    return [stash, sell, gear, cash, find, sale, catalog, houseSort];
  }
}

/** The collect trips' modules, and the realm's counters for naming the one a sale walks to. */
export interface HostTripParts extends CollectParts {
  /** The looks at a token and their answers (`ItemCharges`). */
  charges: Pick<ChargeLedger, 'look'>;
  /** The settings that keep an item off the cash run's sale. */
  config(): AutomationConfig;
  modules(): CollectModules & {
    errands: SaleModules['errands'] & ReturnType<SellDeskParts['modules']>['errands'];
    world:
      | (Pick<WorldGraph, 'byId' | 'shop' | 'item' | 'banks' | 'packRows' | 'spellById'> &
          Pick<WorldGraph, 'mob' | 'lairRoomsOf' | 'sweepTo' | 'beyond'> &
          NonNullable<OutgrownPlannerModules['world']>)
      | undefined;
    walker: CollectModules['walker'] & Pick<Walker, 'stop'>;
    travel: Pick<
      Travel,
      | 'escaping'
      | 'combatOffForRun'
      | 'combatOnAfterRun'
      | 'switchedOnFor'
      | 'startMoving'
      | 'walkIsAsked'
    >;
    loot: CollectModules['loot'] &
      Pick<AutoLoot, 'collectCoins' | 'collectCoinsAsConfigured' | 'dropCoins'>;
    deposit: Pick<AutoDeposit, 'request'>;
    /** The last bare Enter's claim, which a sort's search waits out. */
    tracker: CollectModules['tracker'] & RereadClaims;
    /** What an ended ganghouse sort left in the pack (`SortLeftovers`). */
    belongings: SortLoadSink & HouseReportSink;
  };
  /** What an unfinished quest still needs, which a sale keeps (todo 52). */
  kept: QuestKeep;
}

/** The trips, holding the lap while any runs. */
export function hostTrips(
  automation: AutomationConfig,
  queue: CommandQueue,
  events: StashFetchEvents &
    SellTripEvents &
    GearTripEvents &
    CashRunEvents &
    MobFinderEvents &
    SellRunEvents &
    ShopCatalogEvents &
    HouseSortEvents,
  parts: HostTripParts
): HostTrips {
  const legs = legPlanner(parts.modules);
  // A scroll is read, never worn; with no world database nothing is known to be one.
  const reading = (buy: GearBuy): boolean => {
    const { world } = parts.modules();
    return world !== undefined && teaches(world.item(buy.item));
  };
  const gear = new GearTrip(
    automation.enabled,
    queue,
    {
      ...legs,
      current: () => parts.modules().tracker.current,
      // Planned and walked as the character stands, never round the rooms it ran from:
      // the player asked that survival not shape this trip, only be shown on it.
      routeTo: (room) => parts.modules().errands.planFromHere(room, {}, 'walk'),
      walk: (route, run) => {
        const { walker, tracker } = parts.modules();
        // A run's start line is the trip's (`GearTrip.leg`), said once the switch has answered.
        const leg = { ...ERRAND_LEG, kind: 'walk' as const, offRounds: run, startSaid: !run };
        return walker.start(route, tracker.current, leg);
      },
      busy: parts.busy,
      escaping: () => parts.modules().travel.escaping,
      release: parts.release,
      combatOffForRun: () => parts.modules().travel.combatOffForRun(),
      combatOnAfterRun: (arrived) => parts.modules().travel.combatOnAfterRun(arrived),
      wearing: (bought, state) => {
        const { world } = parts.modules();
        const wanted = bought
          .filter((buy) => !reading(buy))
          .map((buy) => ({
            name: buy.name,
            replaces: buy.replaces,
            hands: world?.item(buy.item)?.weapon?.hands ?? null
          }));
        return wearPlan(wanted, state.inventory.items);
      },
      scrolls: (bought) => bought.filter(reading).map((buy) => buy.name)
    },
    events
  );
  const sell = new SellTrip(
    automation.enabled,
    queue,
    {
      ...legs,
      counterIn: (room) => {
        const { world } = parts.modules();
        const place = world?.byId(room);
        return place === undefined
          ? null
          : (counterIn(place, (id) => world?.shop(id))?.shop ?? null);
      },
      busy: parts.busy,
      release: parts.release,
      wantedBy: (item) => parts.kept.wantedBy(item)
    },
    events
  );
  const cash = new CashRun(automation.enabled, queue, cashRunPlanner(parts), parts.charges, events);
  const find = new MobFinder(automation.enabled, mobFinderPlanner(parts), events);
  const { fighting } = collectPlanner(parts);
  const sale = new SellRun(
    automation.enabled,
    queue,
    sellRunPlanner({ ...parts, fighting }),
    events
  );
  const stash = stashFetchTrip(automation, queue, events, parts);
  const catalog = new ShopCatalog(automation.enabled, queue, shopCatalogPlanner(parts), events);
  const houseSort = new HouseSort(automation.enabled, queue, houseSortPlanner(parts), events);
  const houseReport = (): HouseReport | null => parts.modules().belongings.recallHouseReport();
  return new HostTrips(stash, sell, gear, cash, find, sale, catalog, houseSort, houseReport);
}

/**
 * What every walk through a list of rooms the palette starts reads: the leg,
 * the master switch as *Go to* turns it on, the rooms' names, the fight and
 * the run, and the parts its plan is made from where the character stands.
 */
function roomRoundPlanner(parts: HostTripParts) {
  const m = parts.modules;
  const legs = collectPlanner(parts);
  return {
    ...legs,
    switchedOnFor: (start: () => string | null) => m().travel.switchedOnFor(start),
    nameOf: (room: RoomId) => roomNameOf(m().world, room),
    fightsBack: () => m().combat.willFight,
    escaping: () => m().travel.escaping,
    planParts: {
      here: legs.here,
      world: () => m().world,
      traveller: () => m().errands.travellerNow(m().tracker.current)
    }
  };
}

/** The catalog's planner: the round, the ganghouse shops in walking order from here. */
function shopCatalogPlanner(parts: HostTripParts): ShopCatalogPlanner {
  const { planParts, ...round } = roomRoundPlanner(parts);
  return {
    ...round,
    current: () => parts.modules().tracker.current,
    plan: () => planShopCatalog(planParts)
  };
}

/** The ganghouse sort's planner: the round, the house around here, and where each item goes. */
function houseSortPlanner(parts: HostTripParts): HouseSortPlanner {
  const { planParts, ...round } = roomRoundPlanner(parts);
  const world = () => parts.modules().world;
  return {
    ...round,
    current: () => parts.modules().tracker.current,
    plan: () => planHouseSort(world(), planParts.here()),
    placeOf: (item, room) => houseSortPlace(world(), item, room),
    weightOf: (item) => houseSortWeight(world(), item),
    rereadOwed: () => parts.modules().tracker.lastReread?.owed() === true,
    leftovers: {
      recall: () => parts.modules().belongings.recallSortLoad(),
      keep: (names) => parts.modules().belongings.rememberSortLoad(names)
    },
    report: houseReportWriter({ world, record: () => parts.modules().belongings })
  };
}

/**
 * The find's planner: the round, the plan from where the character stands,
 * and whether the monster looked for is in a room, read off the occupants
 * the realm named (`RoomOccupant.mob`, hydrated once as the room completed).
 */
export function mobFinderPlanner(parts: HostTripParts): MobFinderPlanner {
  const m = parts.modules;
  const { planParts, ...round } = roomRoundPlanner(parts);
  return {
    ...round,
    walk: (route, look) =>
      m().walker.start(route, m().tracker.current, { ...ERRAND_LEG, lookAhead: look }),
    stopWalk: (reason) => m().walker.stop(reason),
    plan: (name) => planMobFind(planParts, name),
    // By the realm's name for it; a monster the room did not hydrate is asked of the realm by its printed name.
    present: (mob, occupants) =>
      occupants.some(
        (who) => who.kind === 'mob' && (who.mob?.name ?? m().world?.mob(who.name)?.name) === mob
      )
  };
}

/** The cash run's planner: the leg, the loop as Play starts it, the tokens carried and the banks. */
function cashRunPlanner(parts: HostTripParts): CashRunPlanner {
  const legs = legPlanner(parts.modules);
  const world = () => parts.modules().world;
  return {
    ...legs,
    current: () => parts.modules().tracker.current,
    startLoop: (name) => {
      const { travel } = parts.modules();
      return travel.switchedOnFor(() => {
        const started = travel.startMoving(name, null, 'errand');
        if ('refused' in started) return started.refused;
        return 'confirm' in started ? t('automation.cashRun.refusalWandered') : null;
      });
    },
    release: parts.release,
    escaping: () => parts.modules().travel.escaping,
    tokens: (state) => {
      const graph = world();
      if (graph === undefined) return [];
      return graph.packRows(state.inventory.items).rows.flatMap((id) => {
        const item = graph.item(id);
        // A landing outside the dataset is a hole in the data, as for the router's portal.
        const lands =
          item !== undefined && landsFromAnywhere(item) ? graph.byId(item.lands) : undefined;
        if (item === undefined || lands === undefined) return [];
        const negates = useNegates(item, (spell) => graph.spellById(spell));
        return [{ item: id, name: item.name, lands: lands.name, fare: item.fare ?? null, negates }];
      });
    },
    nearestBank: () => {
      const { errands, tracker } = parts.modules();
      const here = roomAddress(tracker.current.room);
      const reach = errands.tripReach();
      const graph = world();
      if (here === null || reach === null || graph === undefined) return null;
      const best = nearestOf(graph.banks(), reach.within(here, tuning().cashRun.bankSteps))[0];
      return best === undefined
        ? null
        : { room: roomId(best.place.map, best.place.room), name: best.place.name };
    },
    saleOnTheWay: (bank, tokens) => {
      const reads = saleReadsOf(parts.modules(), parts.config(), parts.kept);
      return reads === null ? NO_SALE : saleOnTheWay(reads, bank, tokens);
    },
    collectCoins: (kinds, until) => parts.modules().loot.collectCoins(kinds, until),
    collectAsConfigured: () => parts.modules().loot.collectCoinsAsConfigured(),
    dropCoins: (counts, state) => parts.modules().loot.dropCoins(counts, state),
    // At whichever bank the run walked to, keeping back the cash on hand at the start.
    deposit: (keep, state) => parts.modules().deposit.request(keep, 'probe', state, true)
  };
}
