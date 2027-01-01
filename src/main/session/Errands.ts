/**
 * The session's reading of the realm for one character: what it costs to move
 * right now (the traveller), what a lair or a room's own spell costs it, where
 * a counter, a trainer, an item and a hunting ground are, and how a quest step
 * is planned and priced. It answers; the walks and errands that act on the
 * answers are `Travel`'s and the automation modules'. Nothing under
 * `automation/` sees `WorldGraph`, and this is the layer that keeps it so. See
 * `mudengine-session` › *Travel and errands are adapters beside the session*.
 */
import { mobRowName } from '../world/rowNames';
import {
  fetchAct,
  type NavigationOracle,
  type Plan,
  type PlannedFetch
} from '../../shared/navigation';
import { KeptUnder } from './keptUnder';
import { Navigation } from './navigation';
import { itemsAsked, tollCharge } from '../world/navigation/exitGates';
import { packHolds, rollPercent, type GateFacts, type TbStat } from '../../shared/gates';
import { median } from '../../shared/median';
import { keyJson, minutesMs } from '../../shared/values';
import { partyFigure, walkersThrough } from '../../shared/barrierHands';
import { killShare } from '../../shared/company';
import type { LeverTurn, WalkKind } from '../../shared/walk';
import { routePricesOf } from '../../shared/walkChoices';
import { sysGoWaysOf, townPhrases } from '../../shared/sysGo';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { SessionModule } from '../automation/Module';
import { RealmSpeed } from '../automation/RealmSpeed';
import { RoundCount } from '../automation/RoundCount';
import { SmashWatch } from './SmashWatch';
import type { KeyedWay } from '../automation/AutoKeys';
import type { RestAwayPlanner } from '../automation/RestAway';
import type { WardSources } from '../automation/Wards';
import type { WalkerEvents, WayLeftOut } from '../automation/walk/ports';
import type { ItemSources } from '../automation/ItemErrand';
import type { OddsPeeker } from './OddsBook';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { RouteOptions, Traveller, WorldGraph } from '../world/WorldGraph';
import { hitWalls } from '../world/navigation/castChain';
import { asksShut } from '../world/navigation/sources';
import type { MobEntity } from '../../shared/entities';
import { nearestCounter } from './supplyCounter';
import { LairCosts, type WeighedLair } from '../world/LairCosts';
import { wearerOf } from '../world/wearer';
import { weighingOf } from '../world/slotGear';
import { gearSlotOf, type Wearer } from '../../shared/gear';
import type { GearWeighing } from '../../shared/gearWeighing';
import { RefusedLegs } from './RefusedLegs';
import { RoomClocks } from './RoomClocks';
import { OpenedWays } from './OpenedWays';
import { KeyDoubts } from './KeyDoubts';
import { lairRunner, runRiskOf, type LairRunner, type RunRiskParts } from '../world/runRisk';
import { fightGuesser, passHere, weighedLair, type Weighing } from '../world/lairWeigh';
import { healthOf, roomHazardShare, walkFunctions, type WalkFunctions } from '../world/walkPrices';
import { putToBook } from '../world/oddsTable';
import type { RouteReadAnswer, RouteReadAsk } from '../world/routeRead';
import type { ArrivalReading } from '../world/arrivalRead';
import { KeptWhileSame } from './keptWhileSame';
import { fitnessKey } from './fitnessKey';
import { soughtRooms } from './soughtRooms';
import { wanderersOf } from '../world/wanderersIn';
import { withChances } from './routeChances';
import { onEachWay } from '../../shared/eachWay';
import {
  portalPhrasesOf,
  portalsToAsk,
  portalsUnagreed,
  type RoutePortal
} from '../../shared/portals';
import type { PortalsShut } from '../../shared/portalsShut';
import { oddsLevels } from '../../shared/survival';
import type { RunRisk } from '../../shared/runPass';
import type { HuntLearned } from './huntExtra';
import type { HuntRating } from './huntRater';
import { HuntSurvey } from './huntSurvey';
import { GatedGrounds } from './gatedGrounds';
import { preferredEdges } from '../world/loopDraft';
import {
  capabilitiesOf,
  CLASS_STEALTH_ABILITY,
  holdsAbility,
  IMMUNE_TO_POISON_ABILITY,
  stealthByRow,
  type Capabilities
} from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import {
  buffNames,
  fightIsRunning,
  ownAlignment,
  sneakersHere,
  standingOf,
  packRows,
  walkerLevels,
  type CarriedItem,
  type CharacterState
} from '../../shared/character';
import { copiesCarried } from '../../shared/charges';
import { chargedInCopper, wealthOf } from '../../shared/coins';
import { type AutomationConfig } from '../../shared/config';
import { type SupplyItem } from '../../shared/packConfig';
import type { KillExpLore, NoEffectLore } from '../../shared/lore';
import type { RoundLore } from '../../shared/rounds';
import type { SpawnLore } from '../../shared/spawns';
import {
  atSpeed,
  restingHealthPerSecond,
  type KeptSpeed,
  type MeasuredRate,
  respawnSeconds,
  type GatedGround,
  type HuntingAdvice,
  type KillPay,
  type SurveyAsk
} from '../../shared/hunting';
import { matchStop, type RoomMatch } from '../../shared/loops';
import { sameItem } from '../../shared/items';
import { type MenacePlayer } from '../../shared/menace';
import { waitsToBeStruck } from '../../shared/mobs';
import { regeneration, type ProwessSheet, type RealmClass } from '../../shared/prowess';
import { attackFor } from '../../shared/attackOptions';
import { fightWords, type FightWords } from './fightWords';
import { EFFECT_ABILITY } from '../../shared/abilities';
import { wardOf, type SpellWard } from '../../shared/spellWard';
import { abilitySum } from '../../shared/light';
import { chooseByExp } from './statGains';
import type { RealmFamily } from '../../shared/realm';
import type { NoticeSink } from '../../shared/decisionSettings';
import {
  countersNow,
  planSpan,
  stepAt,
  stepRefOf,
  questReading,
  type PlanCash,
  type PlanItem,
  type PlanStep,
  type QuestErrand,
  type QuestPlan,
  type QuestWatched,
  type StepRef
} from '../../shared/quests';
import { castNamed, holdsMovement, resolveSpell, spellingsOf } from '../../shared/spellcraft';
import { poolOf, type KillCasting } from '../../shared/spellchoice';
import { statedNow } from '../../shared/stated';
import { carriedCount, namesNoShop, stockCeiling, type SupplyCounter } from '../../shared/supplies';
import { trainingCost, type StatLimits, type TrainedAttribute } from '../../shared/training';
import { keptByParts } from '../../shared/keptByParts';
import { shutPortals } from '../world/navigation/portalRound';
import { counterLine, priceAt, purseOf } from '../world/navigation/purse';
import { roamedFrom } from '../world/navigation/roaming';
import { stepOutOf } from '../world/navigation/stepOut';
import { lapFunctions, plainTraveller, type FightAsked, type LapLegsAsk } from '../world/lapLegs';
import {
  menacePlayerOf,
  type MenaceState,
  prowessSheetOf,
  weighVerdicts,
  wieldedWeapon,
  prowessTargetOf,
  type LairPass,
  type Verdict
} from '../../shared/verdict';
import {
  asDirection,
  counterIn,
  edgeKey,
  roomAddress,
  roomId,
  routeFares,
  placedStops,
  type BuyingPlace,
  type CashPlace,
  type DropSources,
  type FightOdds,
  type NextDoor,
  type RoamedRoom,
  type RoomId,
  type RoomReference,
  type Route,
  type RouteStep,
  type RouteFare,
  type TrainerChoice,
  type WorldRoom,
  type WorldSpell
} from '../../shared/world';

/** Nowhere to get an item. */
const NO_SOURCES: ItemSources = { shops: [], asks: [], droppers: [], lairs: [] };

/** No preferred corridors: one value, so a session with none re-renders nothing. */
const NO_EDGES: ReadonlySet<string> = new Set();

/** The fields `menacePlayerOf` reads, in order, each compared by identity (`keptByParts`). */
type MenaceParts = [
  MenaceState['progress'],
  MenaceState['inventory'],
  MenaceState['buffs'],
  MenaceState['stated'],
  MenaceState['className'],
  MenaceState['party'],
  MenaceState['name'],
  MenaceState['fullName']
];

/** What `chooseAttackSpell` is handed about the caster, before a target. */
export type CastingInput = KillCasting;

/** A route between two rooms, planned as a leg of `kind` (`travellerFor`); a walk when absent. */
export type LegOptions = RouteOptions & { kind?: WalkKind };

/** The route panel's read of a walk, and the figures a walk's time is worked out with. */
export type RouteReads = Pick<
  Errands,
  'routeWithin' | 'routeReadAsk' | 'routeReadDone' | 'arrivalFigures'
>;

/**
 * `planFromHere`'s options. `onFoot` leaves every `sys go` town out, for a
 * walk counted in rooms: one `sys go sil` was one step of Rayzor's 15-room
 * walk back for Soul, Goblin caves to Silvermere (OmniverseBBS, 2026-12-18).
 * `portalsShut` are the portals the way the walk is for goes around, carried
 * on the plan as they were on that way (`Route.portalsShut`).
 */
export type PlanOptions = RouteOptions & { onFoot?: boolean; portalsShut?: PortalsShut };

/** A lap's leg planned, kept with the rooms it steps into (`Errands.standsOnLeg`). */
interface KeptLapLeg {
  way: Route;
  rooms: ReadonlySet<RoomId>;
}

/** A lap's leg that takes long to plan: what the route worker plans it with, and what its answer is kept under. */
export interface LapLegOwed {
  ask: RouteReadAsk;
  key: string;
}

/** A lap's leg as the session reads one off this thread (`LapLegReads`). */
export type LapLegs = Pick<Errands, 'lapLegWithin' | 'lapLegPlanned'>;

/** Where a lap's leg is kept. */
const lapLegAt = (from: RoomId, to: RoomId): string => `${from}>${to}`;

/**
 * The ring of rooms a hunt walks. One lair in reach waits for a spawn,
 * whatever wanderers' rooms fill the loop: look wider first, and keep it when
 * nothing wider turns up.
 */
function nearestRing(
  places: (ring: { rooms: number; radius: number }) => DropSources
): DropSources {
  const { maxLoopRooms: rooms, clusterRadius, lonelyLairRadius } = tuning().hunting;
  const near = places({ rooms, radius: clusterRadius });
  if (placedStops(near) !== 1) return near;
  const wide = places({ rooms, radius: lonelyLairRadius });
  return placedStops(wide) > 1 ? wide : near;
}

/**
 * The realm's answers these read, and no more: the router's, the catalogue's
 * and the quest planner's, which todos 710–712 give homes of their own.
 */
export type ErrandsWorld = Pick<
  WorldGraph,
  | 'asking'
  | 'budgeted'
  | 'buildMobEntity'
  | 'buyingPlaces'
  | 'byId'
  | 'cashPlaces'
  | 'classNamed'
  | 'droppingPlaces'
  | 'killingPlaces'
  | 'everyRoom'
  | 'namedExitItems'
  | 'portalsFrom'
  | 'errand'
  | 'findByName'
  | 'get'
  | 'hazardOf'
  | 'item'
  | 'itemsCasting'
  | 'itemAsks'
  | 'itemSources'
  | 'itemIdNamed'
  | 'lairOf'
  | 'leversFor'
  | 'itemsNamed'
  | 'lair'
  | 'lairEntities'
  | 'wandererEntities'
  | 'mob'
  | 'mobAsPrinted'
  | 'namedClasses'
  | 'namedRaces'
  | 'nearest'
  | 'planStep'
  | 'priceAt'
  | 'quests'
  | 'raceAbilities'
  | 'raceId'
  | 'residentEntities'
  | 'joiners'
  | 'itemSources'
  | 'route'
  | 'shop'
  | 'sweepTo'
  | 'shopPlace'
  | 'size'
  | 'sourcesOf'
  | 'sparedItems'
  | 'spellById'
  | 'spellNamed'
  | 'stockingPlaces'
  | 'stoppersOf'
  | 'trainersTaking'
  | 'withinSteps'
>;

/** What the survey and the odds read of the realm's kept no-effect answers; `AttackSpells` writes them. */
type NoEffectReader = Pick<NoEffectLore, 'hasNoEffect' | 'noEffectChanges'>;

/** What the answers are read from: the realm, the character, what the realm taught. */
export interface ErrandsParts {
  readonly world: ErrandsWorld | undefined;
  readonly tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  /**
   * The rooms' refills the wire timed, what its kills paid solo, and which
   * spells had no effect on which monsters, and what its rounds measured,
   * on this realm (`RealmLore`).
   */
  readonly lore: SpawnLore & KillExpLore & NoEffectReader & RoundLore;
  /** Whether auto-combat is on (the session's held switch): a walk then fights what it meets. */
  readonly combatOn: () => boolean;
  /** Whether `Wards` uses a carried ward before the step into its room (`Wards.using`). */
  readonly wardsUsed: () => boolean;
}

/** What the session that built this answers for it. */
export interface ErrandsSession {
  /** The automation settings as last loaded. */
  config(): AutomationConfig;
  /** Which lineage's arithmetic the server runs, once the wire has said. */
  family(): RealmFamily | null;
  /** The rank each quest has been seen to reach this session. */
  watched(): QuestWatched;
  /** A lair's fight, or one monster's, for this character rested (`OddsBook`). */
  odds(): OddsPeeker;
  /** What hunting each spot paid this character (`Belongings`, todo 70). */
  rates(): ReadonlyMap<string, MeasuredRate>;
  /** A character rated at every lair place and loop of the realm (`HuntRater`). */
  rated(state: CharacterState): HuntRating;
  /** The carried weapon the gear sets wear for a backstab, or null (`EquipmentManager.backstabWeapon`). */
  backstabWeapon(): CarriedItem | null;
  /** The items the wire said have no uses left, by bare name (`ItemCharges.spent`). */
  spent(): readonly string[];
  /** The room a MegaMUD code names on this realm (`RoomNicknames`), or null. */
  roomCoded(code: string): RoomReference | null;
  /** The portals gone around by the way an item is being fetched for (`ItemErrand.owed`), or null. */
  portalsShut(): PortalsShut | null;
  notice: NoticeSink;
}

/** What the hunting planner asks of a character's session. */
export type HuntReach = Pick<
  Errands,
  'reachNow' | 'reachKey' | 'travellerNow' | 'huntLearned' | 'knowsSmash'
>;

export class Errands implements SessionModule {
  private readonly world: ErrandsWorld | undefined;
  /** The attack fought with, typed or chosen (todo 47), and the opener as typed. */
  readonly words: FightWords;
  private readonly tracker: ErrandsParts['tracker'];
  private readonly combatOn: ErrandsParts['combatOn'];
  /** Whether `Wards` uses a carried ward before the step in (`ErrandsParts.wardsUsed`). */
  readonly wardsUsed: ErrandsParts['wardsUsed'];
  private readonly kills: KillExpLore;
  private readonly noEffects: NoEffectReader;
  /** The refill clocks the wire timed, where the world database states none. */
  private readonly clocks: RoomClocks;
  /** How many times faster than the server's own clocks this realm runs, read off its rounds, kept per address. */
  private readonly speed = new RealmSpeed();
  /** The character's own casts and swings a round, counted into the realm's lore. */
  private readonly rounds: RoundCount;
  /** Whether this character has been seen to smash, kept in its record. */
  readonly smash: SmashWatch;
  /** What the realm's rounds measured, for the class every sheet is built with. */
  private readonly measuredRounds: () => ReturnType<RoundLore['measuredRounds']>;
  /** The doors and hidden exits the walk opened, inside their close timers (todo 62). */
  private readonly openedWays = new OpenedWays(() => this.world ?? null);
  /** Shared key names tried at a door and refused (`KeyDoubts`). */
  private readonly keyDoubts = new KeyDoubts();
  /** The walk's two key questions, bound for the walker's events. */
  readonly keyHands: Pick<WalkerEvents, 'keyToUse' | 'keyRefused'> = {
    keyToUse: (keyId) => this.keyToUse(keyId),
    keyRefused: (keyId, name) => this.keyRefused(keyId, name)
  };
  /** The last `fitness` answer and the state it was for; dropped when the family moves. */
  private fitted: { state: CharacterState; key: string } | null = null;
  /** The last `verdictsFor` answer and the state it was for; dropped with `fitted`. */
  private verdictsKept: {
    state: CharacterState;
    verdicts: (entities: readonly MobEntity[]) => Verdict[];
  } | null = null;
  /**
   * `menacePlayer`'s answers, by the fields it reads and the class rows as
   * text: six modules ask it of each line's state, and a status line moves
   * none of them (2026-11-04).
   */
  private readonly menaced = keptByParts(
    4,
    (
      _rows: string,
      world: ErrandsWorld | undefined,
      ...[progress, inventory, buffs, stated, className, party, name, fullName]: MenaceParts
    ): MenacePlayer =>
      menacePlayerOf(
        { progress, inventory, buffs, stated, className, party, name, fullName },
        this.realmClass(),
        (spell) => world?.spellNamed(spell) ?? null
      )
  );
  /** What each room's lair costs this character, remembered per fitness. See `lairDanger`. */
  private readonly lairCosts = new LairCosts((room) => this.weighLair(room));
  /** The one navigation engine for this character (`session/navigation.ts`). */
  private readonly navigation: Navigation;
  /** The grounds behind a level gate, for the survey (todo 2322-01). */
  private readonly gatedGrounds: GatedGrounds;
  /** Where to hunt, off the simulator's rating (`huntSurvey.ts`). */
  private readonly survey: HuntSurvey;
  /**
   * Each lap leg planned, with the rooms it steps into, searched once each:
   * every `standsOnLeg` ask was a search on the socket thread, 9.9 s of the
   * 33.7 s the hosted client stalled in 48 minutes (2026-11-17, todo
   * 20261117-2040-01). A lap planned as it starts fills it (`lapLegWithin`).
   */
  private readonly lapLegs = new KeptUnder<KeptLapLeg>(() => tuning().world.keptLegs);
  /** The refusals that took long to plan, for the next ask of the same leg. */
  private readonly refusedLegs = new RefusedLegs();
  /** The run pricer `travellerNow` hands every route, kept while what it reads holds. */
  private readonly runner = new KeptWhileSame<LairRunner>();
  /** The walk's prices `travellerNow` hands every route, kept while what they read holds. */
  private readonly walkPrices = new KeptWhileSame<WalkFunctions>();
  /** Every toll the realm's exits charge, in copper, cheapest first; read once. */
  private tolls: number[] | null = null;
  /** `gateItems`, read once per realm. */
  private gated: ReadonlySet<number> | null = null;
  /** `hitMosts`, read once per realm. */
  private hits: number[] | null = null;
  /**
   * Edges the live server refused this session (`from|direction`). Handed to
   * every route as `Traveller.refused`, and forgotten on disconnect: a server
   * restart may open what this session saw shut, and the permanent record
   * (`WorldMemory`) deliberately never reaches the pathfinder.
   */
  private readonly refusedEdges = new Set<string>();
  /**
   * The refused edges that are **shut** rather than absent, and have not yet
   * been given back once.
   *
   * The bound on `unrefuseWhatTheRoomPrints`. `refusedEdges` used to be
   * monotonic and that was its bound; taking entries out again needs a new one
   * or a corridor that both prints and refuses cycles — refused, un-refused on
   * the next room block, replanned, refused — at a route search and a move per
   * turn. `There is no exit in that direction!` has four causes
   * (docs/greatermud/movement.md) and two of them are exits the server may
   * still list, so that is not hypothetical.
   *
   * An entry is deleted when it is given back, so each edge is given back at
   * most once per session: the server printing it is a fact worth one retry,
   * and a way that is refused *again* after the room listed it is one the room
   * is not the authority on.
   */
  private readonly shutEdges = new Set<string>();
  /**
   * Room commands whose check can pass later (a room to empty, a roll),
   * refused twice (`from|direction`), and until when routes go round them
   * (todo 65): unlike `refusedEdges` this lapses.
   */
  private readonly forNowEdges = new Map<string, number>();
  /** Rooms run out of for health, and until when they are kept out of (todo 73). */
  private readonly shunned = new Map<RoomId, number>();
  /** The rooms run from that a trip's route has been said to meet, each once per run (todo 19). */
  private readonly ranFromSaid = new Set<RoomId>();
  /** The walks round a room spell said this run (`Route.roundSpell`), by their words. */
  private readonly roundSpellSaid = new Set<string>();
  /** The corridors of this character's preferred routes; null until asked, and after the loops change. */
  private preferred: ReadonlySet<string> | null = null;
  /** The loops and movement settings `preferred` was derived under, as one string. */
  private preferredFor: string | null = null;
  /** Which ask for a plan is current; an earlier chain stops at its next leg. */
  private planAsked = 0;

  constructor(
    parts: ErrandsParts,
    private readonly session: ErrandsSession
  ) {
    this.world = parts.world;
    this.tracker = parts.tracker;
    this.combatOn = parts.combatOn;
    this.wardsUsed = parts.wardsUsed;
    this.clocks = new RoomClocks(parts.lore);
    this.kills = parts.lore;
    this.noEffects = parts.lore;
    this.measuredRounds = () => parts.lore.measuredRounds();
    this.rounds = new RoundCount({
      lore: parts.lore,
      speed: () => this.speed.multiplier,
      swinging: () => this.swinging(),
      fighting: () => this.tracker.current.combat.target,
      spellIn: (line) => this.spellIn(line)
    });
    this.smash = new SmashWatch(() => this.session.notice(t('session.smashLearned')));
    this.words = fightWords({
      combat: () => this.automationConfig.combat,
      current: () => this.tracker.current,
      rows: () => this.classRows(),
      capabilities: () => this.capabilities(),
      targetOf: (name) => {
        const mob = this.world?.buildMobEntity(name, { at: null });
        // A name the world database cannot place is no armour anybody knows: its round is unknown.
        return mob === undefined || mob.source === 'wire' ? null : prowessTargetOf(mob);
      }
    });
    this.navigation = new Navigation({
      world: () => this.world,
      tracker: parts.tracker,
      errands: this,
      odds: () => this.session.odds()
    });
    this.gatedGrounds = new GatedGrounds({
      world: () => this.world,
      navigation: this.navigation,
      errands: this
    });
    this.survey = new HuntSurvey({
      world: this.world,
      rater: { rated: (state) => this.session.rated(state) },
      kills: this.kills,
      config: () => this.automationConfig,
      family: () => this.serverFamily,
      speed: () => this.speed.multiplier,
      rates: () => this.session.rates(),
      pay: (state) => ({
        ...killExpScale(this.kills.allKillExp(), this.world ?? { mob: () => undefined }),
        share: killShare(state)
      }),
      within: (from, steps, state) => this.navigation.withinNow(from, steps, state),
      afterTraining: (state, reach) => this.reachAfterTraining(state, reach),
      shut: (state, from, radius, reach) => this.shutAround(state, from, radius, reach),
      player: (state) => this.menacePlayer(state)
    });
  }

  /** Who this character is, for what it may wield and wear. See `wearerOf`. */
  wearer(): Wearer {
    return wearerOf(this.tracker.current, this.world ?? null);
  }

  /** What this character's gear weights count, for a swap that may give up nothing. See `weighingOf`. */
  gearWeighing(): GearWeighing {
    return weighingOf(this.realmClass(), this.automationConfig);
  }

  /**
   * The engine's walk between two rooms for a traveller already made, or null
   * while worldless: `routeBetween`'s, and the quest book's level walls at a
   * level the character has not reached (`QuestReach`, todo 132).
   */
  legAs(from: RoomId, to: RoomId, traveller: Traveller, options: RouteOptions = {}): Route | null {
    return this.navigation.leg(from, to, traveller, options);
  }

  /** Where a walk of this `kind` turns off for a lever before its way, priced as its replans are. */
  leverTurns(steps: readonly RouteStep[], kind: WalkKind): LeverTurn[] {
    const to = steps.at(-1)?.to ?? null;
    return this.navigation.leverTurns(steps, this.travellerFor(kind, this.tracker.current, to));
  }

  /** The nearest room `want` accepts from where the character stands (`Navigation.nearestRoom`). */
  nearestRoom(want: (room: RoomId) => boolean, steps: number): Route | null {
    return this.navigation.nearestRoom(want, steps);
  }

  /** The plan from where the character stands to a room, keys and fights included (`Navigation.planTo`). */
  planTo(to: RoomId, shut?: PortalsShut): Plan | null {
    return this.navigation.planTo(to, shut);
  }

  /** The way through doors `route` goes round, every key bought (`Navigation.boughtTo`). */
  boughtTo(route: Route): ReturnType<Navigation['boughtTo']> {
    return this.navigation.boughtTo(route);
  }

  private get automationConfig(): AutomationConfig {
    return this.session.config();
  }

  private get serverFamily(): RealmFamily | null {
    return this.session.family();
  }

  /** This realm's `sys go` words: portal steps no room says. */
  private get towns(): ReadonlySet<string> {
    return townPhrases(sysGoWaysOf(this.serverFamily, true));
  }

  /** The room portals `steps` say (`portalPhrasesOf`), this realm's `sys go` towns left out. */
  portalsOf(steps: readonly RouteStep[]): Set<string> {
    return portalPhrasesOf(steps, this.towns);
  }

  /** The portals of `route` this character asks about that its press did not agree to (`portalsUnagreed`). */
  portalsUnagreed(route: Route): RoutePortal[] {
    return portalsUnagreed(
      route,
      this.automationConfig.movement,
      this.towns,
      this.startName(route.steps)
    );
  }

  /** The name of the room `steps` leave first, which no step carries; undefined where the realm has no such room. */
  private startName(steps: readonly RouteStep[]): string | undefined {
    const first = steps[0];
    return first === undefined ? undefined : this.world?.byId(first.from)?.name;
  }

  /** `route` and each way on it with the portals this character asks about, for the panel (issue 29). */
  asked(route: Route): Route {
    const asking = this.automationConfig.movement;
    const towns = this.towns;
    return onEachWay(route, (way) => {
      const ask = portalsToAsk(way.steps, asking, towns, this.startName(way.steps));
      return ask.length === 0 ? { ...way } : { ...way, portalsToAsk: ask };
    });
  }

  /**
   * The room of `ahead` nearest from here, walked as the player's walk
   * (`Navigation.nearestAhead`), round the portals their way goes around.
   */
  nearestAhead(
    ahead: ReadonlyMap<RoomId, number>,
    shut?: PortalsShut
  ): { room: RoomId; at: number } | null {
    const walk = this.travellerFor('walk', this.tracker.current);
    const traveller = shut === undefined ? walk : shutPortals(walk, shut);
    return this.navigation.nearestAhead(ahead, traveller);
  }

  /** The exits the realm refused this character, those refused for now included, by `edgeKey`. */
  refusedWays(): ReadonlySet<string> {
    return this.refusedNow();
  }

  /**
   * On connect and on leaving the realm. An edge the realm refused was refused
   * for *this* character — a door it could not open, an exit its class may not
   * use — so the blacklist goes with it rather than costing the next character
   * corridors it can walk.
   */
  reset(): void {
    this.refusedEdges.clear();
    this.shutEdges.clear();
    this.forNowEdges.clear();
    this.shunned.clear();
    this.ranFromSaid.clear();
    this.roundSpellSaid.clear();
    this.refusedLegs.clear();
    this.clocks.reset();
    this.speed.reset();
    this.rounds.reset();
    this.smash.reset();
    this.openedWays.reset();
  }

  /**
   * Every character line, with its block: an exit the room prints given back,
   * a refill timed (an arrival while a move is unanswered is the next room's),
   * and a rise in health timed for the realm's speed.
   */
  onCharacter(state: CharacterState, block: Pick<Block, 'type' | 'at' | 'groups'>): void {
    this.unrefuseWhatTheRoomPrints(state);
    this.openedWays.onRoom(state);
    this.clocks.onCharacter(state, block, this.tracker.pendingMoves > 0);
    this.speed.healthRose(state.vitals.hp, state.vitals.resting, fightIsRunning(state), block.at);
  }

  /** Where the realm's speed is kept, for the address about to be dialled (`SessionManager.useRealm`). */
  useSpeed(kept: KeptSpeed): void {
    this.speed.useKept(kept);
  }

  /** Every block, changed state or not: a round read for the realm's speed, and counted, and a smash seen to land. */
  onBlock(block: Pick<Block, 'type' | 'at' | 'groups'>, answering: string | null): void {
    this.speed.onBlock(block);
    this.rounds.onBlock(block);
    this.smash.onBlock(block, answering);
  }

  /** The realm's name of the book's spell a landed cast's line names, the longest name first; null for none. */
  private spellIn(line: string): string | null {
    const book = this.tracker.current.spellbook ?? [];
    const realm = (name: string): WorldSpell | null => this.world?.spellNamed(name) ?? null;
    const longest = [...book].sort((a, b) => b.name.length - a.name.length);
    const spell = longest.find((each) => castNamed(line, spellingsOf(each.name, book, realm)));
    return spell === undefined ? null : (realm(spell.name)?.name ?? spell.name);
  }

  /** The attack fought with and the swings the sheet states for it now, which a round's swings are counted at. */
  private swinging(): { kind: string; stated: number } | null {
    const kind = this.realmClass().attack.kind;
    const stated = statedNow(this.tracker.current)?.attacks?.[kind]?.swings;
    return stated === undefined ? null : { kind, stated };
  }

  /** The session's figure for the realm's speed (`RealmSpeed`): the survey's, and every round reader's. */
  get realmSpeed(): number {
    return this.speed.multiplier;
  }

  /** The server's family moved, so every remembered `fitness` is stale. */
  forgetFitness(): void {
    this.fitted = null;
    this.verdictsKept = null;
  }

  /**
   * The loops may have changed, and with them the routes this character
   * prefers; derived again the next time a route is planned. Only when the
   * loops or the movement settings their legs are planned under did move:
   * every settings reload asked, a plan's layer landing among them, and the
   * legs cost 184ms of planning each time (2026-10-02).
   */
  forgetPreferred(): void {
    if (this.preferredKey() !== this.preferredFor) this.preferred = null;
  }

  private preferredKey(): string {
    const { loops, movement } = this.automationConfig;
    return JSON.stringify([loops, movement]);
  }

  /** What the walk tells the session about the ways it met: refused, or opened (todo 62). */
  walkFacts(): Required<Pick<WalkerEvents, 'refused' | 'keptOutForNow' | 'opened'>> {
    return {
      refused: (from, direction, why) => this.noteRefused(from, direction, why),
      keptOutForNow: (from, direction) =>
        stillKept(this.forNowEdges).includes(edgeKey(from, direction)),
      opened: (from, direction, kind, at) => this.openedWays.noteOpened(from, direction, kind, at)
    };
  }

  /**
   * A step the live server refused (`WalkerEvents.refused`): avoided for the
   * session, and said in the words that fit the realm's own record of it.
   */
  noteRefused(...[from, direction, why]: Parameters<NonNullable<WalkerEvents['refused']>>): void {
    const edge = edgeKey(from, direction);
    if (why === 'for-now') {
      const forMs = tuning().walk.refusedForNowMs;
      this.forNowEdges.set(edge, Date.now() + forMs);
      this.session.notice(
        t('session.walk.exitForNow', { direction, seconds: Math.round(forMs / 1000) })
      );
      return;
    }
    this.refusedEdges.add(edge);
    // Only a way the realm records as *shut* can be opened by somebody
    // walking over and pulling its levers, so only that one is ever given
    // back. See `unrefuseWhatTheRoomPrints`.
    if (why === 'shut') this.shutEdges.add(edge);
    /*
     * **Two sentences, because they are two facts.** `The realm data
     * promised an exit that the realm refuses` is true of a corridor the
     * data invented, and was being said about a `Hidden/Needs 2 Actions`
     * exit — which is the realm data being exactly right and the way being
     * shut. Reported as todo 04 with the room in it (`1/1056`), whose
     * north exit is in the file with both its levers. Either way the edge
     * is avoided for the session; what changes is what the console claims,
     * and one of the two tells the player there is something to go and do.
     */
    this.session.notice(
      why === 'shut'
        ? t('session.walk.exitShut', { direction })
        : why === 'checked'
          ? t('session.walk.exitChecked', { direction })
          : t('session.walk.exitRefused', { direction })
    );
  }

  /**
   * Takes an edge back out of `refusedEdges` the moment the server prints it.
   *
   * `refusedEdges` is a *guess* — the server refused a step, so routes avoid
   * that corridor for the session — and nothing ever took an entry out of it
   * again. That is right for a corridor the realm data invented and wrong for
   * every other reason a step can be refused, of which the reported one is a
   * shut gate: the way opens the moment somebody pulls its levers by hand, and
   * every route went on avoiding it until the character reconnected (todo 04,
   * *"routes will avoid it"*).
   *
   * The room's own `Obvious exits:` line is the authority — the same source
   * `Barriers.mustSearchFirst` reads to decide a hidden exit has been found —
   * and a fact printed by the server outranks a guess this client made. So an
   * exit the room lists is not refused, whatever was written down about it.
   *
   * Cheap: it runs only where the room prints something *and* something is
   * refused, which after a healthy session is never.
   */
  private unrefuseWhatTheRoomPrints(state: CharacterState): void {
    if (this.shutEdges.size === 0) return;
    const { map, number } = state.room;
    if (map === null || number === null) return;
    const here = roomId(map, number);
    for (const exit of state.room.exits) {
      const key = edgeKey(here, exit.direction);
      // Spent whether or not the edge was still refused, so the offer is made
      // once per edge per session and cannot become a cycle.
      if (!this.shutEdges.delete(key)) continue;
      if (!this.refusedEdges.delete(key)) continue;
      this.session.notice(t('session.walk.exitBackOpen', { direction: exit.direction }));
    }
  }

  /**
   * A route from where this character is standing to `to`, or the reason
   * there is none.
   *
   * The one statement of what this character costs to move: its level, what
   * it can force or pick, and **the purse**, because a toll gate is priced and
   * a route planned without it walks a penniless character up to one, over and
   * over. `refusedEdges` goes with it, so a corridor the server has already
   * said does not exist is not planned through twice in one session.
   *
   * Shared by the loop's next leg and by a route picking itself back up after
   * a fight, because those two answering the question differently is the
   * "two halves of one gate in two files" failure this codebase keeps
   * relearning — and the purse is exactly the argument it was left out of
   * once already. `kind` says whose leg it is: see `travellerFor`.
   */
  planFromHere(
    to: RoomId,
    options: PlanOptions = {},
    kind: WalkKind = 'walk',
    /**
     * Ways left out: one to ask whether there is another (`ChanceWays`), and
     * the exits the player chose to walk round (`Travel.roundFor`).
     */
    without: readonly WayLeftOut[] = []
  ): Route | string {
    const { traveller, route } = this.legTraveller(to, options, kind, without);
    const key = (): string => this.legKey(to, traveller, route);
    const kept = this.refusedLegs.get(key);
    if (kept !== null) return kept;
    const began = performance.now();
    const plan = this.planFromHereAs(to, traveller, route);
    const leg = typeof plan === 'string' ? plan : this.finishedLeg(plan, options, kind);
    this.refusedLegs.keep(key, leg, performance.now() - began);
    return leg;
  }

  /**
   * What a leg from here rests on (`RefusedLegs`, `LegReads`): where from,
   * where to, how asked, what is passed and carried. `withoutStopper` only
   * adds a trace to the answer, so a stopped lap's retry finds the lap's own.
   */
  private legKey(to: RoomId, traveller: Traveller, options: RouteOptions): string {
    const state = this.tracker.current;
    const reach = this.reachKeyOf(traveller, state);
    const { rows, wealth } = state.inventory;
    const { withoutStopper: _traced, ...asked } = options;
    return keyJson([roomAddress(state.room), to, asked, reach, rows, wealth]);
  }

  /** `legKey` for `planFromHere(to, options, kind)` as the character stands. */
  legKeyNow(to: RoomId, options: PlanOptions, kind: WalkKind): string {
    const { traveller, route } = this.legTraveller(to, options, kind);
    return this.legKey(to, traveller, route);
  }

  /**
   * A leg between two rooms for the character as `state` says it is
   * (`RaftNeeds`: with its raft gone), held to `ms` of the thread; past that,
   * the ask for the route worker. Nothing is said or kept. Null while worldless.
   */
  legForState(
    state: CharacterState,
    from: RoomId,
    to: RoomId,
    kind: WalkKind,
    ms: number
  ): Route | RouteReadAsk | null {
    if (this.world === undefined) return null;
    const traveller = this.travellerFor(kind, state, to);
    const leg = this.world.budgeted(ms, () => this.navigation.leg(from, to, traveller));
    return leg ?? this.readAsk(from, to, {}, traveller, kind === 'lap');
  }

  /** `planFromHere` held to `ms` of the thread: null where its searches ran past that (`LegReads`). */
  legWithin(ms: number, to: RoomId, options: PlanOptions, kind: WalkKind): Route | string | null {
    const plan = (): Route | string => this.planFromHere(to, options, kind);
    return this.world === undefined ? plan() : this.world.budgeted(ms, plan);
  }

  /** `planFromHere` as plain data for the route worker; null while worldless or unplaced. */
  legReadAsk(to: RoomId, options: PlanOptions, kind: WalkKind): RouteReadAsk | null {
    const from = roomAddress(this.tracker.current.room);
    if (from === null) return null;
    const { traveller, route } = this.legTraveller(to, options, kind);
    return this.readAsk(from, to, route, traveller, kind === 'lap');
  }

  /**
   * A leg planned on the route worker, as `planFromHere` answers one: a
   * refusal is kept the same. Only for an ask whose `legKeyNow` still holds.
   */
  legReadDone(answer: RouteReadAnswer, to: RoomId, options: PlanOptions, kind: WalkKind): Route {
    putToBook(this.session.odds(), (id) => this.world?.byId(id), answer.owed);
    this.sayRanFrom(answer.route);
    this.sayRoundSpell(answer.route);
    const leg = this.finishedLeg(answer.route, options, kind);
    this.refusedLegs.keep(() => this.legKeyNow(to, options, kind), leg, Infinity);
    return leg;
  }

  /** The counters asked, the fare read and the portals gone round, on a leg just planned. */
  private finishedLeg(plan: Route, options: PlanOptions, kind: WalkKind): Route {
    const { avoided: _avoided, onFoot: _onFoot, portalsShut, ...routeOptions } = options;
    const asked = this.asked(this.withFare(plan, kind, routeOptions));
    return portalsShut === undefined ? asked : { ...asked, portalsShut };
  }

  /** Who `planFromHere` plans for and what it asks the router, for a leg of `kind` under `options`. */
  private legTraveller(
    to: RoomId,
    options: PlanOptions,
    kind: WalkKind,
    without: readonly WayLeftOut[] = []
  ): { traveller: Traveller; route: RouteOptions } {
    const { avoided, onFoot, portalsShut, ...route } = options;
    const walker = this.travellerFor(kind, this.tracker.current, to);
    const traveller = portalsShut === undefined ? walker : shutPortals(walker, portalsShut);
    const left = without.map((way) => edgeKey(way.from, way.direction));
    const avoidEdges =
      left.length === 0 ? {} : { avoidEdges: new Set([...(traveller.avoidEdges ?? []), ...left]) };
    const rooms = avoided === undefined ? {} : { avoided };
    const towns = onFoot === true ? { sysGo: [] } : {};
    return { traveller: { ...traveller, ...avoidEdges, ...rooms, ...towns }, route };
  }

  /**
   * The steps from here through `rooms` in order, as a lap's legs are planned
   * (`lapTraveller`), or null where any leg cannot be planned. Asked once per
   * `@path` (todo 32); nothing is asked of a counter or said.
   */
  stepsThrough(rooms: readonly RoomId[]): number | null {
    const legs = this.legsThrough(rooms);
    return legs === null ? null : legs.reduce((steps, leg) => steps + leg.steps.length, 0);
  }

  /**
   * The legs from here through `rooms` in order, as a lap walks them
   * (`lapTraveller`), or null where any leg cannot be planned. With
   * `offered`, a leg refused for what it wants fetched first counts as the
   * way it offers (`Route.unlocks`), so a lap's rooms can be read before the
   * lap is started (todo 20261021-1200-01).
   */
  legsThrough(rooms: readonly RoomId[], offered = false): Route[] | null {
    const state = this.tracker.current;
    let from = roomAddress(state.room);
    if (from === null) return null;
    const traveller = this.lapTraveller(state);
    const legs: Route[] = [];
    for (const to of rooms) {
      if (to === from) continue;
      const leg = this.navigation.leg(from, to, traveller);
      const way =
        leg === null ? null : leg.blocked ? (offered ? (leg.unlocks ?? null) : null) : leg;
      if (way === null) return null;
      legs.push(way);
      from = to;
    }
    return legs;
  }

  /**
   * Whether the character stands on the lap's leg from `from` to `to`, as
   * the lap plans it (`lapTraveller`); false while it cannot be placed.
   */
  standsOnLeg(from: RoomId, to: RoomId): boolean {
    const state = this.tracker.current;
    const here = roomAddress(state.room);
    const world = this.world;
    if (here === null || world === undefined) return false;
    const kept = this.lapLegs.under(world, this.lapReachKey(state)).get(lapLegAt(from, to));
    if (kept !== undefined) return kept.rooms.has(here);
    const leg = this.routeBetween(from, to, 'lap');
    return typeof leg !== 'string' && this.keepLapLeg(from, to, leg).has(here);
  }

  /**
   * A lap's leg between two rooms: the one kept, or planned within `ms` of
   * the thread and kept, or what the route worker plans it with
   * (`LapLegReads`). Null while worldless.
   */
  lapLegWithin(from: RoomId, to: RoomId, ms: number): Route | LapLegOwed | null {
    const world = this.world;
    if (world === undefined) return null;
    const state = this.tracker.current;
    const key = this.lapReachKey(state);
    const kept = this.lapLegs.under(world, key).get(lapLegAt(from, to));
    if (kept !== undefined) return kept.way;
    const traveller = this.travellerFor('lap', state, to);
    const leg = world.budgeted(ms, () => this.legAs(from, to, traveller));
    if (leg !== null) {
      const way = this.asRead(leg, 'lap', {});
      this.keepLapLeg(from, to, way);
      return way;
    }
    const ask = this.readAsk(from, to, {}, traveller, true);
    return ask === null ? null : { ask, key };
  }

  /**
   * A lap's leg the route worker planned, as `routeBetween` answers one. It
   * is kept only while the character is as it stood when the leg was asked.
   */
  lapLegPlanned(owed: LapLegOwed, answer: RouteReadAnswer): Route {
    putToBook(this.session.odds(), (id) => this.world?.byId(id), answer.owed);
    const way = this.asRead(answer.route, 'lap', {});
    const world = this.world;
    if (world === undefined || this.lapReachKey(this.tracker.current) !== owed.key) return way;
    this.lapLegs.under(world, owed.key);
    this.keepLapLeg(owed.ask.from, owed.ask.to, way);
    return way;
  }

  /** Keeps a lap's leg under what `lapLegs.under` was last asked for; the rooms it steps into. */
  private keepLapLeg(from: RoomId, to: RoomId, way: Route): ReadonlySet<RoomId> {
    // A leg with no way steps into no room.
    const rooms = new Set((way.blocked ? [] : way.steps).map((step) => step.to));
    this.lapLegs.keep(lapLegAt(from, to), { way, rooms });
    return rooms;
  }

  /** `planFromHere` for a traveller already made, with the counters asked, a room run from and a spell gone round said. */
  private planFromHereAs(
    to: RoomId,
    traveller: Traveller,
    options: RouteOptions = {}
  ): Route | string {
    const here = this.tracker.current.room;
    if (here.map === null || here.number === null) return t('session.loop.unknownRoom');
    const plan =
      this.navigation.leg(roomId(here.map, here.number), to, traveller, options) ??
      t('session.loop.noRealmData');
    if (typeof plan !== 'string') {
      this.sayRanFrom(plan);
      this.sayRoundSpell(plan);
    }
    return plan;
  }

  /** Every room the character can walk to from `from` as it stands, within `steps` moves, kept (`Navigation.withinNow`). */
  reachNow(from: RoomId, steps = Number.POSITIVE_INFINITY): ReadonlyMap<RoomId, number> {
    return this.navigation.withinNow(from, steps);
  }

  /**
   * One trip's traveller, kept out of the `walled` rooms, for many asks: the
   * rooms it reaches from a room within so many moves, with the fewest moves
   * to each, past only what this character can open now (`Navigation.within`);
   * a leg from here (`planFromHere`); and the fights, weighed. Null while
   * worldless.
   */
  tripReach(walled: ReadonlySet<RoomId> = new Set()): {
    within(from: RoomId, steps: number): ReadonlyMap<RoomId, number>;
    leg(to: RoomId): Route | string;
    odds: NavigationOracle;
  } | null {
    const odds = this.navigation.weighing();
    if (odds === null) return null;
    const traveller = { ...this.travellerFor('trip', this.tracker.current), walled };
    return {
      within: (from, steps) => this.navigation.within(from, steps, traveller),
      leg: (to) => this.planFromHereAs(to, traveller),
      odds
    };
  }

  /**
   * Every monster in a room that may attack this character on its own, by
   * name: its lair's and its residents, as the realm states them, and those
   * the wire saw refill it (`SpawnLore.seen`), since the Newhaven Arena has no
   * lair row. One that fights only when hit is left out (`attacksOnSight`
   * false): the Newhaven healer is no danger to a passer-by. An unknown
   * disposition or standing counts.
   */
  monstersIn(id: RoomId): string[] {
    return this.attacking(this.residentsIn(id));
  }

  /**
   * Every monster a pass through a room may meet, by name: `monstersIn`, the
   * wanderers the realm may put there (`wanderersOf`) and those the wire timed
   * walking in (`RoomClocks.wanderers`), which `lairRunner` and the pass share
   * price.
   */
  private threatsIn(id: RoomId): string[] {
    const world = this.world;
    const room = world?.byId(id);
    const wandering =
      world === undefined || room === undefined
        ? []
        : wanderersOf(room, world).map(({ entity }) => entity.name);
    const came = (this.clocks.wanderers(id) ?? []).map((name) => mobRowName(world, name));
    return this.attacking([...this.residentsIn(id), ...wandering, ...came]);
  }

  /** `monstersIn`'s names before those that wait to be struck are left out. */
  private residentsIn(id: RoomId): string[] {
    const world = this.world;
    const room = world?.byId(id);
    const stated =
      world === undefined || room === undefined
        ? []
        : [...world.lairOf(room), ...world.residentEntities(room)].map((mob) => mob.name);
    // A refill seen under a printed name is the realm's row.
    const seen = this.clocks.seenIn(id).map((name) => mobRowName(world, name));
    return [...stated, ...seen];
  }

  /** These monsters once each, less those that fight only when hit (`waitsToBeStruck`). */
  private attacking(names: readonly string[]): string[] {
    const standing = standingOf(this.tracker.current);
    return [...new Set(names)].filter((name) => {
      const mob = this.world?.mob(name);
      return !waitsToBeStruck(
        { disposition: mob?.disposition ?? null, abilities: mob?.abilities },
        standing
      );
    });
  }

  /**
   * The traveller a leg of this kind is planned as: a lap's by distance
   * (`lapTraveller`), a trip's with the rooms run from (`shunned`), a way out
   * to a loop's stop `to` as a walk past the monsters waiting there
   * (`soughtRooms`), and any other walk as the character stands
   * (`travellerNow`). Todo 19: a lap that inherited the rooms run from walked
   * a different way for fifteen minutes. Every leg but the player's own walk
   * is an errand's while one fetches for a way that goes around portals
   * (`ErrandsSession.portalsShut`), and goes around them too.
   */
  private travellerFor(kind: WalkKind, state: CharacterState, to: RoomId | null = null): Traveller {
    const traveller = this.travellerAs(kind, state, to);
    const shut = kind === 'walk' ? null : this.session.portalsShut();
    return shut === null ? traveller : shutPortals(traveller, shut);
  }

  /** `travellerFor`, whatever portals an errand's way goes around. */
  private travellerAs(kind: WalkKind, state: CharacterState, to: RoomId | null): Traveller {
    // A walk nobody is asked about never pays past the fare share, and pays
    // from the purse: it draws no cash (todo 20261024-0804-01).
    const fares = { fareCeiling: this.fareCeiling(state), wealth: state.inventory.wealth };
    switch (kind) {
      case 'lap':
        return { ...this.lapTraveller(state), ...fares };
      case 'trip':
        return {
          ...this.travellerNow(state),
          shunned: this.shunnedNow(),
          ...fares
        };
      case 'join': {
        const walk = this.travellerNow(state);
        if (to === null) return walk;
        return { ...walk, sought: soughtRooms((id) => this.threatsIn(id), to) };
      }
      case 'walk':
        return this.travellerNow(state);
      default: {
        const unreached: never = kind;
        return unreached;
      }
    }
  }

  /** The most a fare may be: `movement.fareShare` of the cash carried and banked; null while unread. */
  fareCeiling(state: CharacterState): number | null {
    const wealth = wealthOf(state);
    const share = this.automationConfig.movement.fareShare;
    return wealth === null ? null : Math.floor((wealth * share) / 100);
  }

  /**
   * What `route`'s fares come to, where the player is asked before it is
   * walked: over the share, or with the cash unread (unknown asks). Null
   * where it charges nothing, or within the share.
   */
  fareOf(
    route: Pick<Route, 'steps'>,
    state: CharacterState = this.tracker.current
  ): RouteFare | null {
    const copper = routeFares(route);
    if (copper === 0) return null;
    const ceiling = this.fareCeiling(state);
    const purse = state.inventory.wealth;
    // Within the share and in the purse: nothing to ask or draw.
    if (ceiling !== null && copper <= ceiling && purse !== null && purse >= copper) return null;
    const share = this.automationConfig.movement.fareShare;
    return { copper, ceiling, wealth: wealthOf(state), purse, share };
  }

  /**
   * The vaults holding `need` copper by the character's record, best first for
   * a stop on the way to `then` from where it stands (`WorldGraph.cashPlaces`):
   * a supply errand short at a counter, a fare short of the purse.
   */
  cashFrom(need: number, then: RoomId | null): CashPlace[] {
    const state = this.tracker.current;
    const here = roomAddress(state.room);
    if (this.world === undefined || here === null) return [];
    return this.world.cashPlaces(state.banks, need, here, then, this.travellerNow(state));
  }

  /** A walk planned for the panel, carrying the fare it asks about (`Route.fare`). */
  private withFare(route: Route, kind: WalkKind, options: RouteOptions): Route {
    if (kind !== 'walk' || options.alternatives !== true) return route;
    const fare = this.fareOf(route);
    return fare === null ? route : { ...route, fare };
  }

  /**
   * A trip's route that met a room run from, said once per run: round it, or
   * through it where no way round is survivable (`Route.ranFrom`).
   */
  private sayRanFrom(plan: Route): void {
    const met = plan.ranFrom;
    if (met === undefined) return;
    const fresh = met.rooms.filter((room) => !this.ranFromSaid.has(room.id));
    if (fresh.length === 0) return;
    for (const room of fresh) this.ranFromSaid.add(room.id);
    const rooms = fresh.map((room) => room.name).join(', ');
    this.session.notice(
      met.round
        ? t('session.walk.roundRanFrom', { rooms })
        : t('session.walk.throughRanFrom', { rooms }),
      'route-shun'
    );
  }

  /** A walk round a room spell whose stopper nobody can get (`Route.roundSpell`), said once a run. */
  private sayRoundSpell(plan: Route): void {
    const round = plan.roundSpell;
    if (round === undefined || this.roundSpellSaid.has(round)) return;
    this.roundSpellSaid.add(round);
    this.session.notice(t('session.walk.roundSpell', { why: round }));
  }

  /**
   * What this character costs to move, as the router prices it.
   *
   * One statement, read by every route this session plans — the loop's leg,
   * a route picking itself up after a fight, the way home from a retreat —
   * and by the route panel through main. The stats off the sheet, the purse,
   * the corridors the server refused this session, and the corridors of the
   * routes this character prefers (`preferredEdges`), unless the caller is
   * the builder, whose drafts plan plainly so what is drawn is what the
   * reduction reproduces.
   */
  travellerNow(state: CharacterState, preferring = true): Traveller {
    const pack = this.packContents(state);
    const up = this.spellsUp(state);
    const usesWards = this.wardsUsed();
    const ward = this.wardNow(state);
    const who = this.gateFactsNow(state);
    const run = this.runnerNow(state);
    const { movement } = this.automationConfig;
    // Leading, the party's best at a lock (the walk sends the best hand), this
    // character's own only behind its switch.
    const picklocks = partyFigure(state, 'picklocks', movement.pickLocks);
    const strength = partyFigure(state, 'strength', movement.bashDoors);
    return {
      ...who,
      strength,
      pickSkill: picklocks ?? undefined,
      own: { picklocks: state.progress.picklocks, strength: state.progress.strength },
      perception: state.progress.perception,
      family: this.serverFamily,
      sysGo: sysGoWaysOf(this.serverFamily, movement.sysGo),
      noVortex: movement.avoidVortex,
      // Only where the source that states the timers is this server's (todo 62's open question).
      ...(this.serverFamily === 'greatermud'
        ? {
            opened: this.openedWays.openAt(
              Date.now(),
              tuning().world.openedWayMs / this.speed.multiplier
            )
          }
        : {}),
      // Leading, the party's best Traps and its size (todo 86): the walk sends the best hand.
      trapSkill: partyFigure(state, 'traps'),
      trapWalkers: walkersThrough(state),
      // And every member's level, which a level gate is judged on as surely as this character's.
      walkers: walkerLevels(state),
      // And which of the two the walker will spend: a door planned on a skill
      // whose switch is off is a door the walk stops at, unless a member has it.
      forcing: {
        pick: movement.pickLocks || picklocks !== null,
        bash: movement.bashDoors || strength !== null,
        search: this.automationConfig.movement.searchHidden,
        levers: this.automationConfig.movement.pullLevers,
        disarm: this.automationConfig.movement.disarmTraps
      },
      // And what this character's settings price a fight, a lair and another way at.
      prices: routePricesOf(this.automationConfig.movement),
      // And what a doubling of a counter's price is worth in steps, choosing where to buy.
      dearerSteps: this.automationConfig.supplies.dearerSteps,
      // Cash and banks, so a player's walk is offered; one the purse cannot pay is refused until the cash is drawn.
      wealth: wealthOf(state),
      // And the cash carried, which pays a toll without a stop at the bank.
      purse: state.inventory.wealth,
      // And the wards the server has stated up with a clock still running,
      // for a room spell one of them stops (todo 105), and whether the ones the
      // pack casts count as up, `Wards` using them before the step in.
      spellsUp: up,
      usesWards,
      // And the room spells a worn item negates, which cost nothing.
      ward,
      ...pack,
      // And the carried items the wire said have no uses left, which no way uses.
      usedUp: this.usedUpNow(state),
      refused: this.refusedNow(),
      ...(preferring ? { preferred: this.preferredEdges() } : {}),
      /*
       * What waits in each room, the run past it, the room's own spell and a
       * one-off hit, against this character as they stand now
       * (`walkFunctions`). The pack and the wards are resolved once, here,
       * for the room's spell: it is priced for every room the A* expands
       * that casts anything, `packContents` walks the whole listing and
       * normalises every name, and `spellsUp` scans the spell table per ward
       * (178ms of a 1.25s route, 2026-10-09). A lair is spared that because
       * `LairCosts` remembers it.
       */
      ...this.walkPricesNow(state, run, pack.keys, up, ward, who, usesWards)
    };
  }

  /**
   * The walk's prices (`walkFunctions`), the same functions for every route
   * while what they read holds (`KeptWhileSame`). The router keeps its draw
   * solves by the traveller, a function by identity, so functions new on every
   * ask solved every draw again for each route: legs out of the Lagoon reef
   * held main 3-9 s at a time on the host (2026-12-19 UTC). They read of the
   * character only `fitness` and the health, and of the rest what is handed in.
   */
  private walkPricesNow(
    state: CharacterState,
    run: LairRunner | null,
    keys: readonly number[],
    up: readonly number[],
    ward: SpellWard,
    who: GateFacts,
    usesWards: boolean
  ): WalkFunctions {
    const { hp, hpMax } = state.vitals;
    // The health by its own figures, `fitness` through `run` (made again when it moves); with
    // no world neither prices anything.
    const read = [run, hp, hpMax, this.world, tuning(), usesWards];
    const parts = [keyJson(keys), keyJson(up), keyJson(ward), keyJson(who)];
    return this.walkPrices.under([...read, ...parts], () =>
      walkFunctions({
        pass: (room) => this.lairPassHere(room, state),
        run,
        hazard: (room, carrying) =>
          this.roomHazard(room, state, carrying, up, ward, who, usesWards),
        health: (maxStandsIn) => this.healthNow(state, maxStandsIn),
        keys
      })
    );
  }

  /**
   * The run pricer a route is handed, one for every search while what it reads
   * holds (`KeptWhileSame`). It prices the wanderers auto-combat would fight as
   * fights, and one the odds book has not run off the realm's numbers (the
   * user, 2026-11-03). Null while worldless.
   *
   * What it reads of the character is named by value: the state is a new
   * object on every line that moves anything, 3.6 times a second for Festus,
   * so a pricer kept by the state was made again for each of a route panel's
   * reads (2026-12-14, 11.3 s for one on the hosted client). `fitness` is who
   * the character is to a monster (`RunCharacter`'s standing); the weighing
   * and the health are what an unrun fight is guessed from; the load and the
   * Stealth are the run's own. The odds are named by the book they are read
   * from (`opened`), and a fight that comes in is the pricer's to read
   * (`fightsRun`).
   */
  private runnerNow(state: CharacterState): LairRunner | null {
    const parts = this.runParts(state, 'lairKnown');
    if (parts === null) return null;
    const fights = this.combatOn();
    const weighing = this.weighing(state);
    const health = state.vitals.hp;
    const { encumbrance, encumbranceMax } = state.inventory;
    const character = [this.fitness(state), keyJson(weighing), health, encumbrance, encumbranceMax];
    const read = [parts.world, tuning(), parts.movement, fights, parts.family];
    const run = [state.progress.stealthSkill, parts.stepMs, parts.roundSeconds];
    return this.runner.under([...character, ...read, ...run, this.session.odds().opened], () =>
      lairRunner({
        ...parts,
        fights,
        guess: fightGuesser(health, weighing),
        fightsRun: () => this.session.odds().fightsRun
      })
    );
  }

  /**
   * What decides whether a route reaches a room, as one string: every stated
   * field of `travellerNow`, so a field added there is in it. The copper
   * carried is there only as how many of the realm's tolls it covers, since
   * a toll is the one exit it opens and the figure itself moves on every kill;
   * the pack only as the items a way asks for (`gateItems`), and the health
   * only as how many of the realm's one-off hits it walls (`hitMosts`), since
   * those are the walls it moves. Its readers (`danger`, `hazard`) are asked
   * live and are not.
   * `TrainErrand.trainersAhead` keeps its routes while this stays the same.
   */
  reachKey(state: CharacterState = this.tracker.current): string {
    return this.reachKeyOf(this.travellerNow(state), state);
  }

  /**
   * `reachKey` for the traveller a lap's leg is planned with (`lapTraveller`
   * and its fares), which `standsOnLeg` keeps its legs under.
   */
  private lapReachKey(state: CharacterState): string {
    return this.reachKeyOf(this.travellerFor('lap', state), state);
  }

  /** `reachKey` for a traveller already made; a fare ceiling counts as the tolls it covers. */
  private reachKeyOf(traveller: Traveller, state: CharacterState): string {
    const { wealth, purse, keys, maybeKeys, fareCeiling, ...reach } = traveller;
    const tollsPaid = this.tollsWithin(wealth);
    const faresPaid = this.tollsWithin(fareCeiling);
    // A toll the purse pays costs nothing, so which ones it pays is part of the reach too.
    const tollsCarried = this.tollsWithin(purse);
    const health = this.healthNow(state, false);
    const hitsWalled =
      health === null ? null : this.hitMosts().filter((most) => hitWalls(most / health)).length;
    // Only what the pack holds that a way asks for: loot and purchases open no way (2026-10-02:
    // a staff bought every 12 s planned every trainer route again each time).
    const opens = this.gateItems();
    const carried = keys?.filter((id) => opens.has(id));
    return keyJson({
      ...reach,
      keys: carried,
      maybeKeys: maybeKeys?.filter((id) => opens.has(id)),
      tollsPaid,
      tollsCarried,
      faresPaid,
      hitsWalled,
      fights: this.combatOn()
    });
  }
  /** How many of the realm's tolls `copper` pays; null while it is unread. */
  private tollsWithin(copper: number | null | undefined): number | null {
    return copper === null || copper === undefined
      ? null
      : this.tollPrices().filter((toll) => toll <= copper).length;
  }

  /**
   * Every item a way asks the pack about: what an exit names (`namedExitItems`)
   * and each item an exit's or a portal's gates or script lines ask for
   * (`itemsAsked`). The names alone missed three of the four items a hidden
   * exit wants, and two portals, on Paradigm (2026-10-06), so carrying one
   * moved no `reachKey`.
   */
  private gateItems(): ReadonlySet<number> {
    if (this.gated !== null) return this.gated;
    const world = this.world;
    const items = new Set<number>(world?.namedExitItems() ?? []);
    for (const room of world?.everyRoom() ?? []) {
      const ways = [...room.exits, ...(world?.portalsFrom(roomId(room.map, room.room)) ?? [])];
      for (const way of ways) {
        if (way.requirement === undefined || way.requirement === null) continue;
        for (const item of itemsAsked(way.requirement)) items.add(item);
      }
    }
    this.gated = items;
    return items;
  }

  /** The tolls the realm's exits charge (`tollCharge`, an unpriced one included), cheapest first. */
  private tollPrices(): number[] {
    if (this.tolls !== null) return this.tolls;
    const prices = new Set<number>();
    for (const room of this.world?.everyRoom() ?? []) {
      for (const exit of room.exits) {
        if (exit.requirement?.kind === 'toll') prices.add(tollCharge(exit.requirement));
      }
    }
    this.tolls = [...prices].sort((a, b) => a - b);
    return this.tolls;
  }

  /** The most of each one-off hit a way in the realm lands (`Requirement.hit`), smallest first. */
  private hitMosts(): number[] {
    if (this.hits !== null) return this.hits;
    const mosts = new Set<number>();
    for (const room of this.world?.everyRoom() ?? []) {
      for (const way of this.world?.portalsFrom(roomId(room.map, room.room)) ?? []) {
        if (way.requirement.hit !== undefined) mosts.add(way.requirement.hit.most);
      }
    }
    this.hits = [...mosts].sort((a, b) => a - b);
    return this.hits;
  }

  /** The health the character has now, for a share of it, null while unread (`healthOf`). */
  healthNow(state: CharacterState, maxStandsIn: boolean): number | null {
    return healthOf(state.vitals, maxStandsIn);
  }

  /**
   * What a lap's leg costs to move: the distance, and whether each way can be
   * passed at all — never what is waiting on it.
   *
   * A loop is walked for the monsters on it, so pricing them re-routes the
   * lap around its own purpose. Kept: the gates (doors, keys, levels, class,
   * counters), the purse for a toll, the edges the server refused, and a room whose spell moves the
   * character, which is not a way to arrive anywhere. Dropped: the lair, the
   * room's damage and a fall's, the preferred corridors, and the rooms run from (todo 19,
   * never on `travellerNow`). See `mudengine-automation` › *A lap walks the
   * shortest way*.
   */
  /**
   * What a lap's legs are planned with on the route worker, as plain data:
   * the traveller `routeBetween` plans a lap leg with, its functions dropped
   * (`lapFunctions` builds them there), and the purse (`LapPlanner`).
   */
  lapLegAsk(state: CharacterState): Pick<LapLegsAsk, 'traveller' | 'purse'> {
    return { traveller: plainTraveller(this.travellerFor('lap', state)), purse: purseOf(state) };
  }

  /** A fight a lap leg asked about, weighed as the session's own lap leg weighs it. */
  lapFight(asked: FightAsked): FightOdds {
    return this.navigation.weighing()?.fight(asked.monster, asked.room) ?? { kind: 'unread' };
  }

  lapTraveller(state: CharacterState): Traveller {
    const priced = this.travellerNow(state, false);
    return {
      ...priced,
      danger: undefined,
      runDeath: undefined,
      fullHealth: state.vitals.hpMax,
      ...lapFunctions(this.world, priced)
    };
  }

  /**
   * Who this character is, as a gate reads it (`judge`): the traveller's own
   * facts, and the room spell's (`hazardOf`). Each null is *nobody has said*,
   * which the router and the room spell never read as the gate passing.
   */
  gateFactsNow(state: CharacterState): GateFacts {
    return {
      level: state.progress.level ?? null,
      /*
       * The join between the sheet's word and the realm's row id, made once
       * for every reader. `wearerOf` makes the same join for what a character
       * may *wear*; both go through `WorldGraph.classNamed` so a Paladin
       * cannot be one class to a helm and another to a corridor.
       */
      classId:
        this.world && state.className ? (this.world.classNamed(state.className)?.id ?? null) : null,
      // The same join one column across, for a race-gated exit.
      raceId: this.world && state.race ? this.world.raceId(state.race) : null,
      /*
       * The one fact here that is not off the stat sheet: the sheet carries no
       * standing, so the roster's own row for this character is the only place
       * it appears. Null for the first seconds of every session.
       */
      alignment: ownAlignment(state),
      // And the quest counters: null until `abil` has answered (`Routines.oweOnEntry`).
      counters: state.abilities
    };
  }

  /**
   * What a room's own spell is expected to cost this character, as a share of
   * the health it has now (`roomHazardShare`). The pack and the bar are read
   * at the call.
   */
  roomHazard(
    room: WorldRoom,
    state: CharacterState,
    carrying: readonly number[],
    up: readonly number[],
    ward: SpellWard,
    who: GateFacts,
    /** The traveller's own reading of the switch (`Traveller.usesWards`), so its key and prices agree. */
    usesWards: boolean = this.wardsUsed()
  ): number | null {
    const world = this.world;
    if (!world) return null;
    const wards = { spellsUp: up, ward, usesWards };
    return roomHazardShare(
      world,
      room,
      { ...who, ...wards },
      carrying,
      this.healthNow(state, true)
    );
  }

  /**
   * What running with combat off is reckoned against (todo 23): the character
   * as it stands, the walk's sneak, the round and the step at the realm's
   * speed, and every lair and wanderer by its own fight in the odds book.
   * Null with no world database.
   */
  private runParts(
    state: CharacterState,
    /** `lair` queues an unrun fight (a route to be read); `lairKnown` does not (a search). */
    read: 'lair' | 'lairKnown' = 'lair'
  ): RunRiskParts | null {
    const world = this.world;
    if (!world) return null;
    const { roundSeconds, stepMs } = atSpeed(tuning().hunting, this.speed.multiplier);
    return {
      state,
      movement: this.automationConfig.movement,
      family: this.realmClass().family,
      world,
      lairOdds: (room) => this.session.odds()[read](room),
      passOdds: (room) =>
        read === 'lair' ? this.session.odds().pass(room) : this.session.odds().passKnown(room),
      mobOdds: (name) =>
        read === 'lair' ? this.session.odds().mob(name) : this.session.odds().mobKnown(name),
      roundSeconds,
      stepMs
    };
  }

  /** The risk of running this route as the character stands (`runRiskOf`). */
  runRisk(route: Route): RunRisk {
    const parts = this.runParts(this.tracker.current);
    return parts === null ? { death: null, lairs: [] } : runRiskOf(route, parts);
  }

  /**
   * The weighed pass for a room, remembered until the character's fitness
   * moves (`passHere`, `LairCosts`). The arithmetic is the room appraisal's
   * (`appraiseRoom`), run on the lair's monsters, so the Room card and the
   * router cannot disagree about how hard a monster is (todo 13).
   */
  private lairPassHere(room: WorldRoom, state: CharacterState): LairPass | null {
    if (!this.world) return null;
    return passHere(this.lairCosts, this.fitness(state), room, (id) => this.clocks.wanderers(id));
  }

  /**
   * The figures a lair's cost depends on, as one string, so a change to any
   * of them drops every remembered room. The sheet, the weapon in hand, the
   * class row, the standing (which decides who attacks on sight), the
   * server's family, what `stat all` still states, the attack typed
   * (`combat.attack`) and the items held that a monster spares their holder
   * for (`sparedItems`, todo 31); not the rest of the pack, the purse
   * nor the health itself, which move every room and change no blow.
   */
  fitness(state: CharacterState): string {
    // Asked once per lair a search expands; a state is never edited in place.
    if (this.fitted?.state === state) return this.fitted.key;
    const spared = this.world?.sparedItems();
    const key = this.fitnessOf(state, this.serverFamily, this.words.attack().verb, spared);
    this.fitted = { state, key };
    return key;
  }

  /** `fitness` kept by the parts of a state it reads (`fitnessKey`). */
  private readonly fitnessOf = fitnessKey();

  /** One room's lair, weighed against the character as it stands (`weighedLair`). */
  private weighLair(id: RoomId): WeighedLair {
    const world = this.world;
    if (!world) return { pass: null, statedLair: false };
    const state = this.tracker.current;
    return weighedLair(
      {
        world,
        family: this.serverFamily,
        came: (room) => this.clocks.wanderers(room),
        verdicts: this.verdictsFor(state),
        standing: standingOf(state)
      },
      id
    );
  }

  /**
   * What monsters are weighed against for the character as it stands: the
   * sheet, the weapon and the class row, read once for every monster asked
   * about after.
   */
  private weighing(state: CharacterState): Weighing {
    const { family, attack } = this.realmClass();
    const weapon = wieldedWeapon(state.inventory.items);
    return [this.menacePlayer(state), tuning().menace, this.sheetOf(state), weapon, family, attack];
  }

  /** The character's sheet as the realm's class row reads it. */
  private sheetOf(state: CharacterState): ProwessSheet {
    const { combat, magery, crits, rounds } = this.realmClass();
    return prowessSheetOf(state, { combat, magery, crits, rounds });
  }

  /**
   * The room appraisal's arithmetic on monsters, against the character as it
   * stands (`weighing`). Kept for the state: a route read weighs hundreds of
   * lairs against one character, and reading the sheet, the weapon and the
   * class row again for each was 30% of the weighing on the hosted client
   * (2026-12-16 UTC). A state is replaced, never changed (`fightWords`).
   */
  private verdictsFor(state: CharacterState): (entities: readonly MobEntity[]) => Verdict[] {
    if (this.verdictsKept?.state === state) return this.verdictsKept.verdicts;
    const weighing = this.weighing(state);
    const verdicts = (entities: readonly MobEntity[]): Verdict[] =>
      weighVerdicts(entities, ...weighing);
    this.verdictsKept = { state, verdicts };
    return verdicts;
  }

  /**
   * The trainers that will take this character, cheapest first (todo 18).
   *
   * Addressed at the character because the answer is about *its* level and
   * class, and asked on demand: the picker is the reader and a list stale the
   * moment the character levels has no business on a push.
   *
   * Empty for a level the client has not read. That is the honest answer and
   * not a shortcut: `trainsLevel` compares against a number, and guessing one
   * would offer a room the server refuses — the walk across two maps this
   * whole query exists to avoid.
   */
  trainers(level: number | null = this.tracker.current.progress.level): TrainerChoice[] {
    const state = this.tracker.current;
    const world = this.world;
    if (world === null || world === undefined || level === null) return [];
    const classId = state.className ? (world.classNamed(state.className)?.id ?? null) : null;
    return world.trainersTaking(level, classId).map((found) => ({
      shop: found.trainer.id,
      name: found.trainer.name,
      map: found.map,
      room: found.room,
      roomName: found.roomName,
      cost: trainingCost(level, found.trainer.markup),
      minLevel: found.trainer.minLevel ?? null,
      maxLevel: found.trainer.maxLevel ?? null
    }));
  }

  /**
   * The room run out of for health: a trip's route goes round it for a while
   * where a way round is survivable (todos 73, 19). A loop's lap and the
   * player's own walk never do.
   */
  shun(room: RoomId): void {
    this.shunned.set(
      room,
      Date.now() + minutesMs(this.automationConfig.movement.avoidRanFromMinutes)
    );
    this.ranFromSaid.delete(room);
  }

  /** The refused edges, with those refused for now still kept out of; the lapsed dropped. */
  private refusedNow(): ReadonlySet<string> {
    if (this.forNowEdges.size === 0) return this.refusedEdges;
    return new Set([...this.refusedEdges, ...stillKept(this.forNowEdges)]);
  }

  /** The rooms still kept out of, the lapsed dropped. */
  private shunnedNow(): ReadonlySet<RoomId> {
    return new Set(stillKept(this.shunned));
  }

  /**
   * With a level ready to train, the rooms reachable at the level it is about
   * to be from wherever it may train (todo 71): the trainer the player chose,
   * else any that takes the level and is reached from here, since which one
   * the trip picks is weighed then. A ground behind an exit for levels up to
   * this one is reachable from inside it now and shut once trained: the cave
   * bear's dungeon is entered by a `Level: 0 to 5` stair, and Soul hunted it
   * from inside at 5. Null with no level ready, or no trainer reached.
   */
  private reachAfterTraining(
    state: CharacterState,
    reach: ReadonlyMap<RoomId, number>
  ): ReadonlyMap<RoomId, number> | null {
    const { level, expNeeded } = state.progress;
    const world = this.world;
    if (!world || level === null || expNeeded === null || expNeeded > 0) return null;
    const chosen = this.automationConfig.train.trainer;
    const trainers = this.trainers(level).filter(
      (each) => (chosen <= 0 || each.shop === chosen) && reach.has(roomId(each.map, each.room))
    );
    if (trainers.length === 0) return null;
    const traveller = { ...this.travellerNow(state), level: level + 1 };
    // A room counts while any trainer the trip might walk to gets back to it.
    const union = new Map<RoomId, number>();
    for (const trainer of trainers) {
      const from = roomId(trainer.map, trainer.room);
      for (const [id, steps] of this.navigation.within(from, Number.POSITIVE_INFINITY, traveller)) {
        union.set(id, Math.min(steps, union.get(id) ?? steps));
      }
    }
    return union;
  }

  /**
   * The order one quest step's several items are best fetched in (todo 01).
   *
   * The card's own question, addressed and asked on demand: the realm states
   * a step's items in the order its opcodes run, which is nobody's walk, and
   * `WorldGraph.errand` answers with the shortest one from where this
   * character is standing through a place for each of them and back to the
   * asker. Priced by **this** traveller, like every other plan main makes —
   * the lair, the room's own spell and the door that wants a strength this
   * character has not got all decide the order, and a walk chosen for
   * somebody else is a walk this one cannot take.
   *
   * Null for a step the realm does not hold, a character the client cannot
   * place, and a step with fewer than two things to go and get: all three are
   * *there is no walk to order here*, and the card then draws the item list
   * exactly as it did before.
   */
  questErrand(ref: StepRef): QuestErrand | null {
    const world = this.world;
    if (world === undefined) return null;
    const step = world
      .quests()
      .map((quest) => stepAt(quest, ref))
      .find((found) => found !== undefined);
    if (step === undefined) return null;
    const here = roomAddress(this.tracker.current.room);
    if (here === null) return null;
    return world.errand(step, here, this.travellerNow(this.tracker.current));
  }

  /**
   * The character's own stock rows that a plan should fill, with the realm's
   * id for each.
   *
   * Short of the **ceiling**, not of the floor: a list saying *keep three,
   * carry six* is asking for six before setting out, and four torches at the
   * door of a fortress is how a run ends up in the dark (2026-09-22). A row
   * naming no counter is `AutoLoot`'s to fill off the floor, and an unlisted
   * pack is not an empty one.
   */
  private stockShort(state: CharacterState): Array<{ id: number; row: SupplyItem }> {
    const world = this.world;
    if (world === undefined) return [];
    // Nothing is planned against a switch that is off: `Supplies.fetch`
    // would answer *Auto-Supplies is off* and the run would wear the refusal
    // for a torch the quest never asked for.
    if (!this.automationConfig.enabled || !this.automationConfig.supplies.enabled) return [];
    if (packRows(state.inventory) === null) return [];
    const wanted = this.automationConfig.supplies.items.filter(
      (row) =>
        row.buy && row.shop.trim().length > 0 && carriedCount(state, row.name) < stockCeiling(row)
    );
    if (wanted.length === 0) return [];
    const named = world.itemsNamed(wanted.map((row) => row.name));
    return wanted.flatMap((row) => {
      const found = named[row.name];
      return found === undefined ? [] : [{ id: found.id, row }];
    });
  }

  /**
   * Whether the leg about to be walked is where the stock list should be
   * filled — the run's own answer to *this torch has burnt out*.
   *
   * The question is never *are we short*, which a status line answers, but
   * **is it worth the detour now**: a counter already on the way costs
   * nothing and is taken at once, and one off the way waits for the leg that
   * passes nearest it, which may be this one and may be the sixth. Priced
   * with `buyingPlaces`' own figure — steps out of the way and back onto the
   * road — so the comparison is in the units the plan is drawn in.
   *
   * Asked once per step of a run, and only when something is below its floor,
   * because each answer is a sweep pair per leg still to walk.
   */
  questRestock(to: RoomId | null, later: readonly RoomId[]): PlanItem | null {
    const world = this.world;
    const here = roomAddress(this.tracker.current.room);
    if (world === undefined || here === null) return null;
    const state = this.tracker.current;
    const short = this.stockShort(state).filter(
      ({ row }) => carriedCount(state, row.name) < row.min
    );
    if (short.length === 0) return null;
    const traveller = this.travellerNow(state);
    const mine = new Map<number, BuyingPlace>();
    for (const place of world.stockingPlaces(
      short.map(({ id }) => id),
      here,
      to,
      traveller
    )) {
      const best = mine.get(place.item);
      if (best === undefined || place.detour < best.detour) mine.set(place.item, place);
    }
    /*
     * The legs the plan still has after this one, each priced from the room
     * the leg before it ends in — and the first of them from **here** where
     * this step names no room, or the leg this one would be compared against
     * goes unpriced.
     */
    const legs: Array<{ from: RoomId; to: RoomId | null }> = [];
    let from = to ?? here;
    for (const room of later) {
      legs.push({ from, to: room });
      from = room;
    }
    // Cheapest first, so two rows short do not settle it by the order they
    // were typed into the item list.
    const ranked = short
      .flatMap(({ id, row }) => {
        const place = mine.get(id);
        return place === undefined ? [] : [{ id, row, place }];
      })
      .sort((one, two) => one.place.detour - two.place.detour);
    const nearer =
      ranked.length === 0 || ranked[0]!.place.detour === 0
        ? new Map<number, number>()
        : this.nearestLater(
            ranked.map(({ id }) => id),
            legs,
            traveller
          );
    for (const { id, row, place } of ranked) {
      // A counter already on the road wins outright and is never compared.
      if (place.detour > 0 && (nearer.get(id) ?? Infinity) < place.detour) continue;
      return {
        id,
        name: row.name,
        held: false,
        hand: false,
        count: stockCeiling(row),
        stock: row.min,
        source: {
          how: 'buy',
          shops: [place.shop],
          at: { room: roomId(place.map, place.room), place: place.roomName },
          detour: place.detour
        }
      };
    }
    return null;
  }

  /**
   * The cheapest detour each of these items would cost on any leg the plan
   * still has to walk.
   *
   * **One sweep pair per leg for the whole list**, never one per item:
   * `buyingPlacesFor` takes several for exactly this reason, and a pair each
   * was the eight Dijkstras a river crossing cost before it did.
   */
  private nearestLater(
    items: readonly number[],
    legs: ReadonlyArray<{ from: RoomId; to: RoomId | null }>,
    traveller: Traveller
  ): Map<number, number> {
    const best = new Map<number, number>();
    for (const leg of legs) {
      for (const place of this.world?.stockingPlaces(items, leg.from, leg.to, traveller) ?? []) {
        const seen = best.get(place.item);
        if (seen === undefined || place.detour < seen) best.set(place.item, place.detour);
      }
    }
    return best;
  }

  /**
   * The plan to reach one step of a quest from where this character stands:
   * the steps still to do up to it, each with what it gathers, where it
   * happens and whether the way there exists (`WorldGraph.planStep`).
   *
   * **Paced across the event loop**, one step per turn, the way `FightLog`
   * folds a long file: each step is an A* per leg and a chain to its ninth
   * rank is nine of them, which held the socket's thread for over a second
   * on Paradigm when it was one call. A refusal answers nothing: no world, or
   * a step no quest holds.
   *
   * Where the counter stands is `questReading`, the card's own ranking with
   * the card's own mark handed in, so the plan and the track cannot start
   * from two different ranks. The traveller carries the counter the
   * character *will* hold at each step, since the way into a chain's later
   * rooms is routinely gated on the rank the step before hands out. `along`
   * is how many party members a run takes, whose copies it gathers too.
   */
  async questPlan(ref: StepRef, marked: number | null, along = 0): Promise<QuestPlan | null> {
    const world = this.world;
    const odds = this.navigation.weighing();
    if (world === undefined || odds === null) return null;
    const quest = world.quests().find((each) => stepAt(each, ref) !== undefined);
    const target = quest === undefined ? undefined : stepAt(quest, ref);
    if (quest === undefined || target === undefined) return null;
    // A later ask supersedes this chain: the answer would be thrown away by
    // the card, and nine A*s for it would still be paid on the socket's thread.
    this.planAsked += 1;
    const asked = this.planAsked;
    const state = this.tracker.current;
    const counters = countersNow(state.abilities ?? null, this.session.watched());
    const standing = questReading(quest.id, counters, this.session.watched(), marked);
    const fromRank = standing.held ? standing.rank : null;
    // A complete listing that does not name the counter has stated it, at zero.
    const stated = standing.held || counters?.complete === true;
    const here = roomAddress(state.room);
    const carrying = packRows(state.inventory);
    const traveller = this.travellerNow(state);
    // With party members along, the copies earlier steps take are no longer in the pack.
    const taken = new Map<string, number>();
    const party =
      along === 0
        ? null
        : {
            size: along + 1,
            carried: (name: string) => carriedCount(state, name) - (taken.get(name) ?? 0)
          };
    const steps: PlanStep[] = [];
    // What earlier legs decided to buy against a spell on the way, so a later
    // leg through the same rooms reads the spell as stopped rather than
    // buying a second waterskin.
    const supplies: number[] = [];
    // And the character's own stock list, which nothing about a quest run
    // used to fill: each row short of its ceiling, and the leg whose detour
    // to a counter is cheapest, decided as the legs are priced.
    const stocking = this.stockShort(state);
    const stockAt = new Map<number, { step: number; detour: number; item: PlanItem }>();
    let at: RoomId | null = here;
    let rank = fromRank ?? 0;
    let moves = 0;
    for (const step of planSpan(quest, stepRefOf(target), fromRank)) {
      const before = step.from ?? rank;
      const priced = {
        ...traveller,
        counters: {
          sums: { ...(counters?.sums ?? {}), [quest.id]: before },
          complete: counters?.complete ?? false
        }
      };
      // The hunts are the errand's laps, so the plan reads them on the lap's
      // own traveller, carrying the same counter.
      const lap = { ...this.lapTraveller(state), counters: priced.counters };
      const planned = world.planStep(quest, step, at, carrying, priced, odds, supplies, lap, party);
      // The odds of the step's roll off this character's own sheet, where
      // the sheet prints the stat the script names (todo 106).
      const chance =
        planned.roll === undefined
          ? null
          : rollPercent(
              planned.roll.stat,
              statFigure(state, planned.roll.stat),
              planned.roll.value
            );
      steps.push(
        planned.roll === undefined || chance === null
          ? planned
          : { ...planned, roll: { ...planned.roll, chance } }
      );
      moves += planned.moves ?? 0;
      for (const item of planned.items) {
        if (item.stops !== undefined && !supplies.includes(item.id)) supplies.push(item.id);
        if (item.hand && item.copies !== undefined && item.name !== undefined) {
          taken.set(item.name, (taken.get(item.name) ?? 0) + item.copies);
        }
      }
      if (stocking.length > 0 && at !== null) {
        const to = planned.at === undefined ? null : planned.at.room;
        for (const place of world.stockingPlaces(
          stocking.map((row) => row.id),
          at,
          to,
          priced
        )) {
          const row = stocking.find((each) => each.id === place.item);
          const best = stockAt.get(place.item);
          if (row === undefined || (best !== undefined && best.detour <= place.detour)) continue;
          stockAt.set(place.item, {
            step: steps.length - 1,
            detour: place.detour,
            item: {
              id: row.id,
              name: row.row.name,
              held: false,
              hand: false,
              count: stockCeiling(row.row),
              stock: row.row.min,
              source: {
                how: 'buy',
                shops: [place.shop],
                at: { room: roomId(place.map, place.room), place: place.roomName },
                detour: place.detour
              }
            }
          });
        }
      }
      // The next leg starts where this act happens, reached or not: a plan
      // that stopped pricing at the first blocked room would say nothing
      // about the eight after it.
      if (planned.at !== undefined && world.byId(planned.at.room) !== undefined)
        at = planned.at.room;
      rank = step.to ?? rank;
      await nextTurn();
      if (asked !== this.planAsked) return null;
    }
    /*
     * The stock rows go on last, each on the leg it costs least to stop on —
     * which is the whole of *delay it until a step where we would be closer*.
     * Before the step's own items, because the run gathers in the plan's
     * order and a torch is wanted for the walk rather than for the act.
     */
    for (const { step: index, detour, item } of stockAt.values()) {
      const step = steps[index];
      if (step === undefined) continue;
      steps[index] = { ...step, items: [item, ...step.items], moves: (step.moves ?? 0) + detour };
      moves += detour;
    }
    const reachable = steps.some((step) => step.reachable === false)
      ? false
      : steps.every((step) => step.reachable === true)
        ? true
        : null;
    const fromPlace = here === null ? undefined : world.byId(here)?.name.trim();
    const money = this.cashFor(steps, state, here);
    return {
      ...stepRefOf(target),
      ...(here === null ? {} : { from: here }),
      ...(fromPlace === undefined || fromPlace.length === 0 ? {} : { fromPlace }),
      fromRank,
      stated,
      steps: money.steps,
      reachable,
      moves,
      ...(money.cash === undefined ? {} : { cash: money.cash })
    };
  }

  /**
   * The plan's counters priced, and the cash for them found (todo 00): each
   * buy row takes what its counter charges, and the whole is set against the
   * purse and the vaults the record names — the question `Supplies` asks of
   * each purchase as the run makes it, asked once of the whole plan so the
   * card can say before the press that a run would stand at a counter.
   */
  private cashFor(
    steps: PlanStep[],
    state: CharacterState,
    here: RoomId | null
  ): { steps: PlanStep[]; cash?: PlanCash } {
    let owed = 0;
    let unpriced = 0;
    let bought = 0;
    let first: RoomId | null = null;
    const priced = steps.map((step) => ({
      ...step,
      items: step.items.map((item): PlanItem => {
        const source = item.source;
        if (source.how !== 'buy') return item;
        const copper =
          source.at === undefined || item.name === undefined
            ? null
            : this.priceAt(item.name, source.at.room);
        if (item.held !== true) {
          bought += 1;
          first ??= source.at?.room ?? null;
          // A top-up buys what the pack lacks of its ceiling, as `Supplies` does.
          const count =
            item.stock !== undefined && item.name !== undefined
              ? Math.max(0, (item.count ?? 1) - carriedCount(state, item.name))
              : (item.count ?? 1);
          if (copper === null) unpriced += 1;
          else owed += chargedInCopper(copper, state.progress.charm) * count;
        }
        return copper === null ? item : { ...item, source: { ...source, copper } };
      })
    }));
    if (bought === 0) return { steps: priced };
    const purse = state.inventory.wealth;
    const cash: PlanCash = { owed, unpriced, purse, short: false };
    // An unread purse and an unplaced character are unknown, never short.
    if (purse !== null && owed > purse && this.world !== undefined && here !== null) {
      const bank = this.world.cashPlaces(
        state.banks,
        owed - purse,
        here,
        first,
        this.travellerNow(state)
      )[0];
      if (bank === undefined) cash.short = true;
      else {
        cash.bank = {
          name: bank.name,
          room: roomId(bank.map, bank.room),
          place: bank.roomName,
          copper: bank.copper
        };
      }
    }
    return { steps: priced, cash };
  }

  /** The room next door a hunt for `mob`'s drop steps out to and back from (`stepOut.ts`). */
  stepOutOf(room: RoomId, mob: string): NextDoor | null {
    return stepOutOf({ world: this.world, leg: this.lapLeg }, room, mob);
  }

  /** The rooms round `room` its resident `mob` can have walked off to, in walking order (`roaming.ts`). */
  roamedFrom(room: RoomId, mob: string): RoamedRoom[] {
    const traveller = this.travellerFor('lap', this.tracker.current);
    const odds = this.navigation.weighing();
    // A win nobody could weigh is not known to be one, as for an area search.
    const risky = (id: RoomId): boolean =>
      this.monstersIn(id).some((name) => {
        const fight = odds?.fight(name, id);
        return fight?.kind !== 'win' || fight.survives === null;
      });
    return roamedFrom({ world: this.world, leg: this.lapLeg, traveller, risky }, room, mob);
  }

  /** A lap's leg between two rooms, or why there is none. */
  private readonly lapLeg = (from: RoomId, to: RoomId): Route | string =>
    this.routeBetween(from, to, 'lap');

  /**
   * The one source the navigation engine chose for an item, in the shape the
   * item errand fetches from: a counter, a word, or a lair. A planned counter
   * is on the plan's way, so stopping there adds nothing to it (`detour` 0).
   * Null where the world database no longer has the room or its counter.
   */
  plannedSources({ step, moves }: PlannedFetch): ItemSources | null {
    const room = this.world?.byId(step.room);
    if (room === undefined) return null;
    const act = fetchAct(step);
    switch (act.kind) {
      case 'buy': {
        const counter = counterIn(room, (shop) => this.world?.shop(shop));
        return counter === undefined
          ? null
          : { ...NO_SOURCES, shops: [{ ...counter, detour: 0, moves }] };
      }
      case 'say': {
        const ask = { room: step.room, roomName: room.name, say: act.say, steps: moves };
        const summons = act.summons === undefined ? {} : { summons: act.summons };
        return { ...NO_SOURCES, asks: [{ ...ask, ...summons }] };
      }
      case 'kill': {
        const lair = { id: step.room, name: room.name, mob: act.dropper, steps: moves };
        // A dropper only ever summoned is placed nowhere itself (`Dropper.placed`).
        return act.summoner === undefined
          ? { ...NO_SOURCES, droppers: [{ mob: act.dropper, placed: 1 }], lairs: [lair] }
          : {
              ...NO_SOURCES,
              droppers: [{ mob: act.dropper, placed: 0 }],
              lairs: [{ ...lair, via: act.summoner }]
            };
      }
      default: {
        const never: never = act;
        return never;
      }
    }
  }

  /**
   * Where the realm says an item comes from, from where the character stands
   * and on the way to `to` (todo 07; re-ranked 2026-09-16): the counters that
   * stock it, least out of the way first, and the rooms anywhere in the realm
   * whose lair or resident is a monster that drops it, nearest first.
   *
   * **The counters are `WorldGraph.buyingPlaces`' answer, taken whole.** This
   * used to rank the realm's shop **names** by how near each one's room was,
   * and it had two ways of being wrong at once: a name standing in several
   * rooms was priced at infinity and sank to the bottom of the list whatever
   * was in it, and the winner was then handed on as a name for the shopping
   * errand to resolve — which refused it for the ambiguity this had just
   * created. Nearness was the wrong question besides: what matters is how far
   * off the road the stop is, and the router answers that.
   *
   * **The lairs are `WorldGraph.droppingPlaces`' answer, realm-wide**, never
   * the survey's: the survey ranks by what a lair *pays* and leaves out the
   * trivial, which is exactly the sort of monster that carries a key. And
   * **priced with the lap's own traveller**, since the loop that walks them is
   * planned with it (`mudengine-automation` › *A lap walks the shortest way*):
   * ranked on `travellerNow`, the lair's own danger walled the very rooms the
   * errand was going to fight in. The counters keep the route's prices, as a
   * shopping leg does.
   */
  itemSources(item: { id: number; name: string }, to: RoomId | null): ItemSources {
    const world = this.world;
    const state = this.tracker.current;
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return NO_SOURCES;
    const traveller = this.travellerNow(state);
    const shops = world.buyingPlaces(item.id, here, to, traveller);
    // And where saying something gets it, walked as the counter is (todo 806).
    const asks = world.itemAsks(item.id, here, traveller);
    const why = asksShut(
      world.itemSources(item.id),
      traveller,
      { id: item.id, name: item.name },
      { itemName: (id) => world.item(id)?.name }
    );
    const shut = why === null ? {} : { shut: why };
    const lap = this.lapTraveller(state);
    const drops = nearestRing((ring) => world.droppingPlaces(item, here, lap, ring));
    return { shops, asks, droppers: drops.droppers, lairs: drops.lairs, ...shut };
  }

  /**
   * Where to go and kill any of these monsters, the rooms of one ring in
   * walking order, priced as a dropper's are. Null while the character is
   * placed nowhere or no world database is loaded.
   */
  monsterPlaces(monsters: readonly string[]): DropSources | null {
    const world = this.world;
    const state = this.tracker.current;
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return null;
    const lap = this.lapTraveller(state);
    return nearestRing((ring) => world.killingPlaces(monsters, here, lap, ring));
  }

  /** The grounds behind a level gate from `from` (`GatedGrounds.around`), as the survey lists them. */
  private shutAround(
    state: CharacterState,
    from: RoomId,
    radius: number | null,
    reach: ReadonlyMap<RoomId, number>
  ): GatedGround[] {
    const steps = radius ?? Number.POSITIVE_INFINITY;
    return this.gatedGrounds.around(state, from, steps, reach, tuning().hunting.maxSpots);
  }

  /**
   * Where this character should hunt: every lair place and shelf loop the
   * simulator rated that the exits reach (`HuntSurvey`), unbounded unless
   * `radius` says otherwise. `as` surveys a character other than the one on
   * the wire: the same one with a stat raised, or in other gear.
   */
  huntingGrounds(
    radius: number | null,
    measure: string | null = null,
    ask: SurveyAsk = {}
  ): HuntingAdvice {
    return this.survey.grounds(radius, measure, { as: this.tracker.current, ...ask });
  }

  /** Whether the simulator is still rating the character as it stands, for a reader that waits on it. */
  ratingPending(): boolean {
    return this.session.rated(this.tracker.current).kind === 'pending';
  }

  /**
   * Where character points raise the exp rate most (`train.pick: exp`, todo
   * 83): the survey run for the character as it stands and again with each
   * stat's next `statHorizon` points (`chooseByExp`).
   */
  statsByExp(
    state: CharacterState,
    current: Record<TrainedAttribute, number>,
    limits: Record<TrainedAttribute, StatLimits>
  ): ReturnType<typeof chooseByExp> | null {
    // While the simulator still rates any of the characters weighed, there is nothing to compare: asked again.
    let pending = false;
    const chosen = chooseByExp(
      state,
      current,
      limits,
      { horizon: this.automationConfig.train.statHorizon, places: tuning().train.statPlaces },
      (as) => {
        const advice = this.huntingGrounds(null, null, { as, gatedGrounds: false });
        pending ||= advice.pending;
        return advice.spots;
      }
    );
    return pending ? null : chosen;
  }

  /**
   * The better lair, in a sentence, for the lap that stopped for earning too
   * little — or null when nothing within `hunting.betterSpotRadius`
   * has a known rate. The stop was already loud; this makes it useful.
   */
  betterHuntingWords(): string | null {
    const advice = this.huntingGrounds(this.automationConfig.hunting.betterSpotRadius, null, {
      gatedGrounds: false
    });
    const best = advice.spots.find((spot) => spot.estimate.expPerHour !== null);
    const first = best?.rooms[0];
    if (!best || !first || best.estimate.expPerHour === null) return null;
    return t('session.hunt.better', {
      mobs: best.mobs.map((mob) => mob.name).join(', '),
      room: `${first.name} ${first.map}/${first.room}`,
      steps: first.steps,
      rate: Math.round(best.estimate.expPerHour).toLocaleString()
    });
  }

  /**
   * The name to type for a key this character is actually carrying.
   *
   * Both halves are refusals rather than defaults, and each is the same
   * refusal something else in this file already makes:
   *
   * - **An unlisted pack is not an empty one, and it is not a full one
   *   either.** `packKnown` is the gate the router and `AutoKeys` both read,
   *   and it is what stops a `use` going out on the strength of a pack nobody
   *   has read — the answer would be `Your command had no effect.`, said for
   *   a key the character may well be holding.
   * - **A row the realm cannot name is not typed.** `use  n` is not a
   *   command, and inventing a name for the row would be a guess with a door
   *   on the end of it.
   *
   * The realm's own spelling is what goes out, not the pack listing's: the
   * two agree for a key, and the realm's is the one the row is keyed by.
   */
  keyToUse(keyId: number): string | null {
    const pack = this.packContents(this.tracker.current);
    // A shared name that may be the key is tried too: the server says if it is not.
    if (!pack.packKnown || packHolds(pack, keyId) === 'absent') return null;
    return this.world?.item(keyId)?.name ?? null;
  }

  /** The key a walk tried at a door had no effect; true when a shared name's row is ruled out. */
  keyRefused(keyId: number, name: string): boolean {
    return this.keyDoubts.refuse(this.tracker.current, keyId, name);
  }

  /**
   * What the pack holds, as `Items` row ids, for a keyed door and an item
   * gate — one question the server answers one way, so one field.
   *
   * **Both halves of the listing**, because the server prints them as two:
   * `You are carrying …` and `You have the following keys: bone key.` are
   * separate lines and separate fields, and a keyed door asked only about
   * the first would find no key in a pack that has one.
   *
   * Only the names the realm places, and only where a name resolves to a
   * single row: twenty of the shipped realm's item names are shared, four
   * of them keys, and a pack that guessed which `iron key` it was carrying
   * would open a door on a coin toss. The pack itself is the maintained
   * listing (`replayPack`), so this is as current as the last `i` plus
   * every pick-up since.
   *
   * **The join itself moved onto the state** (2026-09-15): `Inventory.rows` is
   * made at the tracker's one commit point, so the quest book can tick what is
   * carried without a second reading of the same question in the window — and
   * the A* stopped re-walking the whole pack for every room it expands that
   * casts something.
   *
   * `packKnown` says whether that list is an answer or a silence. `i` is in
   * the default `onEnterRealm`, so it is true within a second of entering the
   * realm on any ordinary configuration — but the probe list is the player's,
   * and a character told never to ask on the way in must not silently become
   * a character whose every keyed door is a wall.
   *
   * **Its own method because two things ask it** (2026-09-06): the router,
   * through `travellerNow`, and `AutoKeys`, which decides whether to pick a
   * key up off the floor. Those two reading the pack differently is the "two
   * halves of one gate in two files" failure at its worst — the client would
   * bend down for a key it already had, or stand on one it needed.
   */
  packContents(state: CharacterState): {
    keys: number[];
    maybeKeys: number[];
    packKnown: boolean;
  } {
    return {
      keys: state.inventory.rows,
      maybeKeys: this.keyDoubts.open(state),
      packKnown: state.inventory.listedAt !== null
    };
  }

  /**
   * The rows of the carried items whose uses the wire said are gone
   * (`ItemCharges.spent`), for `Traveller.usedUp`. By the pack's own rows, so
   * a name two rows share names neither. With two copies carried the count
   * read is one copy's and nothing says which, so the item is left out and
   * its way is offered as with the count unread.
   */
  private usedUpNow(state: CharacterState): number[] {
    const spent = this.session.spent();
    if (spent.length === 0 || this.world === undefined) return [];
    const named = this.world.itemsNamed(spent);
    return spent.flatMap((name) => {
      const id = named[name]?.id;
      if (id === undefined || !state.inventory.rows.includes(id)) return [];
      return copiesCarried(state.inventory.items, name) === 1 ? [id] : [];
    });
  }

  /**
   * What the realm says the exits of the room being stood in demand.
   *
   * The **realm's** exit list rather than the printed one, because that is
   * what the router plans through: it holds hidden exits the server never
   * prints, and a key picked up for a door the client has not found yet is
   * still the key the route will want. An unplaced room has no list, which is
   * the refusal every other realm lookup makes rather than guessing.
   */
  keyedWaysHere(state: CharacterState): KeyedWay[] {
    const { map, number } = state.room;
    if (!this.world || map === null || number === null) return [];
    const room = this.world.get(map, number);
    if (room === undefined) return [];
    const ways: KeyedWay[] = [];
    for (const exit of room.exits) {
      const requirement = exit.requirement;
      if (requirement === null) continue;
      // Both instructions that name an item, because `edgeBlock` reads both
      // the same way: a `Key:` lock and an `Item:` gate ask *is this thing in
      // the pack*, and one of them bending down and the other not would be
      // one gate answered two ways.
      if (requirement.kind !== 'key' && requirement.kind !== 'item') continue;
      if (requirement.keyId === undefined) continue;
      // The realm's own name for the row travels with it, so `AutoKeys` can
      // tell *this floor holds nothing relevant* from *this floor holds
      // something of that name and the realm has three of them* — and say the
      // second one out loud instead of standing there.
      const named = this.world.item(requirement.keyId)?.name;
      ways.push({
        keyId: requirement.keyId,
        direction: exit.direction,
        ...(named === undefined ? {} : { itemName: named })
      });
    }
    return ways;
  }

  /**
   * The corridors of every route this character prefers, derived once from
   * its loops and kept until the loops or the realm change.
   *
   * Derived here rather than in the graph because a stop is resolved the way
   * a loop's stop is (`findStop`), and a route with a stop the realm cannot
   * settle is said out loud once — a preference that silently prefers
   * nothing is a setting somebody edits and then waits to see work. Each leg
   * by `lapTraveller`, so the corridor preferred is the one the lap walks.
   */
  preferredEdges(): ReadonlySet<string> {
    if (this.preferred !== null) return this.preferred;
    if (!this.world) return NO_EDGES;
    this.preferredFor = this.preferredKey();
    const found = preferredEdges(
      this.world,
      this.automationConfig.loops,
      (stop) => this.stopRoom(stop),
      this.lapTraveller(this.tracker.current)
    );
    for (const name of found.unresolved) {
      this.session.notice(t('session.loop.preferUnresolved', { loopName: name }));
    }
    this.preferred = found.edges;
    return found.edges;
  }

  /** Where a loop's stop is, by name and optional coordinates. */
  findStop(stop: {
    name: string;
    at: { map: number; room: number } | null;
  }): { map: number; room: number } | string {
    const match = this.matchStop(stop);
    switch (match.kind) {
      case 'one':
        return match.at;
      case 'none':
        return t('session.loop.unknownStopName', { name: stop.name });
      // A loop that guessed which Town Gates would walk somewhere the player did not mean.
      case 'several':
        return t('session.loop.ambiguousStopName', {
          count: match.rooms.length,
          name: stop.name,
          map: match.rooms[0]!.map,
          room: match.rooms[0]!.room
        });
      default: {
        const never: never = match;
        return never;
      }
    }
  }

  /** Every room a stop could be, by its address or its name. See `matchStop`. */
  matchStop(stop: Parameters<Errands['findStop']>[0]): RoomMatch {
    return matchStop(stop, (name) => this.world?.findByName(name) ?? []);
  }

  /** The room a MegaMUD code names on this realm, or null. See `roomNamed`. */
  roomCoded(code: string): RoomReference | null {
    return this.session.roomCoded(code);
  }

  /** A loop's stop as a room, or null where `findStop` cannot settle it. */
  stopRoom(stop: Parameters<Errands['findStop']>[0]): RoomId | null {
    const found = this.findStop(stop);
    return typeof found === 'string' ? null : roomId(found.map, found.room);
  }

  /**
   * The spells the server has stated up on this character with a countdown
   * still running, as the realm's ids (todo 105). Only a stated clock — the
   * Paramud `st` sheet's timer — because a buff recorded without one may
   * have lapsed, and the router prices on nothing that may have. Every name
   * a buff could be is resolved, as `Blessings.sameSpell` resolves one.
   */
  spellsUp(state: CharacterState): number[] {
    const world = this.world;
    if (world === undefined || state.buffs.length === 0) return [];
    const now = Date.now();
    const up: number[] = [];
    for (const buff of state.buffs) {
      if (buff.expiresAt === undefined || buff.expiresAt <= now) continue;
      for (const name of buffNames(buff)) {
        const id = world.spellNamed(name)?.id;
        if (id !== undefined && !up.includes(id)) up.push(id);
      }
    }
    return up;
  }

  /**
   * What the counter in this room charges for one of a thing by this name, in
   * copper before charm — the shelf row the name answers to, priced by the
   * realm (`WorldGraph.priceAt`). Null where the room holds no counter, the
   * shelf no such row, or the realm file no coin.
   */
  priceAt(name: string, shop: RoomId): number | null {
    return this.world === undefined ? null : priceAt(this.world, name, shop);
  }

  /** What one of `name` weighs at the counter in `shop`, from its realm row (todo 80). */
  weightAt(name: string, shop: RoomId): number | null {
    return this.world === undefined
      ? null
      : (counterLine(this.world, name, shop)?.line.encumbrance ?? null);
  }

  /**
   * Where a supply's shop is, settled the way a loop's stop is.
   *
   * The room the list states first — six rooms are called General Store and
   * the one the player chose is the one that counts — and the shop's name
   * through `shopPlace` where it states none, refused where the name is in
   * several rooms or none. A resolved room whose realm row holds no shop is
   * refused too: the list may have been written against a different realm.
   * A row naming no shop is bought at the nearest counter that sells it
   * (`nearestCounter`, todo 49), less the ones `passOver` found without it.
   */
  shopRoom(item: SupplyItem, passOver: ReadonlySet<RoomId>): SupplyCounter {
    const world = this.world;
    if (world === undefined) return { kind: 'refused', why: t('session.loop.noRealmData') };
    if (item.at !== null) {
      const placed = world.get(item.at.map, item.at.room);
      if (placed === undefined || placed.shop === undefined) {
        const why = t('session.supplies.noShopAt', { map: item.at.map, room: item.at.room });
        return { kind: 'refused', why };
      }
      const shop = world.shop(placed.shop);
      const room = roomId(item.at.map, item.at.room);
      return { kind: 'counter', room, name: shop?.name ?? placed.name, moves: null };
    }
    if (namesNoShop(item)) {
      const state = this.tracker.current;
      const here = roomAddress(state.room);
      const traveller = (): Traveller => this.travellerNow(state);
      return nearestCounter(world, item.name, here, traveller, passOver);
    }
    const place = world.shopPlace(item.shop);
    if (place === undefined) {
      return { kind: 'refused', why: t('session.supplies.shopUnplaced', { shop: item.shop }) };
    }
    if (place.at === 'several') {
      const why = t('session.supplies.shopAmbiguous', { shop: item.shop, count: place.count });
      return { kind: 'refused', why };
    }
    const room = roomId(place.map, place.room);
    return { kind: 'counter', room, name: item.shop, moves: null };
  }

  /**
   * The character's own side of the combat arithmetic, for the engine's
   * ranking and the room's appraisal alike: the realm's `CombatLVL` and
   * `MageryLVL` for this class — the stat sheet prints neither — and which
   * lineage's formulas the server runs.
   *
   * Read at the point of use rather than captured, because `this.world`
   * arrives with `useRealm` and the class is not known until a stat sheet
   * has been read. The server's family (`Vocabulary.family`, through
   * `ErrandsSession.family`) and not the realm data's, deliberately: this
   * decides which *formulas* run, and the formulas are the server's. The two
   * can legitimately differ — see `Vocabulary.noteFamily` — and on the
   * shipped configuration they do. `attack` is the word priced:
   * the word fought with (`words.attack`), unless a what-if names another.
   */
  realmClass(attack = this.words.attack().verb): RealmClass {
    return {
      ...this.classRows(),
      attack: attackFor(attack, this.capabilities().abilities),
      verb: attack
    };
  }

  /**
   * The server's family and the word fought with, as `realmClass` says them,
   * for a reader of those two alone: the odds key is asked with every state,
   * and the class and race rows are read again for each `realmClass`.
   */
  fought(): Pick<RealmClass, 'family' | 'verb'> {
    return { family: this.serverFamily, verb: this.words.attack().verb };
  }

  /** What the worn gear negates, and ImmuPoison off the class and race rows (`wardOf`). */
  wardNow(state: CharacterState): SpellWard {
    return wardOf(state.inventory.items, this.poisonImmunity());
  }

  /** The ImmuPoison sum off the class and race rows; null where neither holds a row or is read. */
  private poisonImmunity(): number | null {
    const capabilities = this.capabilities();
    if (holdsAbility(capabilities, IMMUNE_TO_POISON_ABILITY) !== true) return null;
    return abilitySum(capabilities.abilities ?? [], IMMUNE_TO_POISON_ABILITY);
  }

  /** `realmClass` without the attack, which `words` prices every attack from. */
  private classRows(): Omit<RealmClass, 'attack' | 'verb'> {
    const row = this.world?.classNamed(this.tracker.current.className ?? '') ?? null;
    const abilities = this.capabilities().abilities;
    return {
      combat: row?.combat ?? null,
      magery: row?.magery ?? null,
      mageryType: row?.mageryType ?? null,
      family: this.serverFamily,
      crits: abilities === null ? 0 : abilitySum(abilities, EFFECT_ABILITY.crits),
      poisonImmunity: this.poisonImmunity(),
      rounds: this.measuredRounds()
    };
  }

  /**
   * What this character can do, from the realm's class and race rows.
   *
   * One reading for every module that asks, because the server asks one
   * question: `GetAbility(x)` looks across every container, and a Ninja's
   * picklocks and a Gnome's are the same fact to it. Read at the point of use
   * like `realmClass`, since the world arrives with `useRealm` and neither
   * word is known until a stat sheet has been read.
   *
   * `null` where neither row is known, which every reader treats as *unknown*
   * rather than *no* (todo 22).
   */
  capabilities(): Capabilities {
    const rows = this.rows();
    return capabilitiesOf(rows.classRow, rows.raceRow);
  }

  /** Whether the class or race row lets this character sneak and backstab (`stealthByRow`). */
  canHide(): boolean | null {
    const rows = this.rows();
    return stealthByRow(rows.classRow, rows.raceRow);
  }

  /** This character's class and race rows, each null until read and placed in the realm. */
  private rows(): {
    classRow: ReadonlyArray<readonly [number, number]> | null;
    raceRow: ReadonlyArray<readonly [number, number]> | null;
  } {
    const world = this.world;
    const state = this.tracker.current;
    return {
      classRow: state.className ? (world?.classNamed(state.className)?.abilities ?? null) : null,
      raceRow: state.race ? (world?.raceAbilities(state.race) ?? null) : null
    };
  }

  /** Leading, the members here whose class row grants `ClassStealth`; a class with no row never counts. */
  sneakers(state: CharacterState): string[] {
    const rowOf = (className: string) => this.world?.classNamed(className)?.abilities ?? null;
    return sneakersHere(state, (className) =>
      holdsAbility(capabilitiesOf(rowOf(className), null), CLASS_STEALTH_ABILITY)
    );
  }

  /** Smash is learned in play, so no row grants it: seen to land, or listed by `abil`. */
  knowsSmash(): boolean {
    return this.smash.knows(this.tracker.current);
  }

  /** What a monster's blow or cast is measured against (`menacePlayerOf`). */
  menacePlayer(state: CharacterState): MenacePlayer {
    const { progress, inventory, buffs, stated, className, party, name, fullName } = state;
    return this.menaced(
      JSON.stringify(this.realmClass()),
      this.world,
      ...[progress, inventory, buffs, stated, className, party, name, fullName]
    );
  }

  /**
   * What `chooseAttackSpell` needs to say which spell this character would
   * cast a round, as `AttackSpells` picks it: the whole book under Auto
   * Choose Best Spell (todo 108), else the book's entry for `spells.attack`
   * (2026-10-05: a spell typed there was charged its mana and priced as
   * melee). Null where neither casts, the book is unread or lacks the spell,
   * or no realm can price it.
   */
  castingInput(
    state: CharacterState,
    sheet: ProwessSheet,
    family: RealmFamily | null
  ): CastingInput | null {
    const { autoChoose, attack, killConfidence } = this.automationConfig.spells;
    if (state.spellbook === null || this.world === undefined) return null;
    const world = this.world;
    const realm = (name: string): WorldSpell | null => world.spellNamed(name) ?? null;
    const named = autoChoose ? null : resolveSpell(attack, state.spellbook, realm).known;
    if (!autoChoose && named === null) return null;
    return {
      book: named === null ? state.spellbook : [named],
      realm,
      level: state.progress.level,
      // The full pool: the survey prices a fight begun rested, not the one in progress.
      mana: state.vitals.manaMax ?? state.vitals.mana,
      sheet,
      family,
      // The class row says kai before a statline has: a Mystic never casts an attack from it.
      pool: poolOf(state.vitals.manaType, world.classNamed(state.className ?? '')?.mageryType),
      killConfidence,
      noEffectOn: (spell, monster) => this.noEffects.hasNoEffect(spell, monster)
    };
  }

  /** How many times the realm's kept no-effect answers have changed, as a key: a kill priced with them is stale when it moves. */
  noEffectsKey(): string {
    return String(this.noEffects.noEffectChanges());
  }

  /**
   * Which slot an equipment set's item goes in, and how many hands it takes.
   *
   * **The pack first, the catalogue second.** A carried item already carries
   * the realm's own reading joined onto it (`ItemEntity.realmSlot`,
   * `weapon.hands`), resolved against the row this character is actually
   * holding; the catalogue is a name, and a name can hold several rows — the
   * `flail` that is one-handed in one row and two-handed in another is the
   * measured case (`src/shared/items.ts`). Null where neither can say, which
   * `kitFor` and `swapPlan` both read as *unknown* rather than as a refusal.
   */
  gearSlotOf(name: string): string | null {
    return gearSlotOf(this.tracker.current.inventory.items, name, this.world);
  }

  gearHandsOf(name: string): 1 | 2 | null {
    const carried = this.tracker.current.inventory.items.find((item) => sameItem(item.name, name));
    return carried?.weapon?.hands ?? this.world?.itemsNamed([name])[name]?.weapon?.hands ?? null;
  }

  /**
   * What the character has to see by — realm data crossed with the pack.
   *
   * The realm's item table is what says a `glowing pearl` is a light at all
   * (`kind: 'light'`); the `i` listing is what says how many charges are left,
   * and the server treats a spent one as absent — `use glowing pearl` answers
   * `You don't have glowing pearl.` for a pearl reading `(Readied/0)`, measured
   * live 2026-08-27. Neither half answers alone.
   *
   * **A spent light beats a full one** in the answer, because the point of
   * asking is the warning: a character carrying a dead pearl and a live torch
   * is fine, so `carried` wins the moment anything usable is found, and `spent`
   * is only reported when nothing usable was.
   *
   * Nothing is claimed about whether a carried light is *burning*. Nothing on
   * the wire says so.
   */
  lightSource(state: CharacterState): {
    state: 'spent' | 'carried' | 'none';
    name: string | null;
  } {
    if (!this.world) return { state: 'none', name: null };
    const named = this.world.itemsNamed(state.inventory.items.map((item) => item.name));
    let spent: string | null = null;
    for (const item of state.inventory.items) {
      if (named[item.name]?.kind !== 'light') continue;
      // Charges unstated is not zero: the listing simply did not count, and a
      // warning fired on an unknown would cry wolf on every torch.
      if (item.charges !== 0) return { state: 'carried', name: item.name };
      spent ??= item.name;
    }
    return spent === null ? { state: 'none', name: null } : { state: 'spent', name: spent };
  }

  /**
   * What the realm says the spells an onset names do to movement, three ways.
   *
   * `EffectTracker.heldByOnset` reads the same rows and sets the flag where
   * one holds; the walker's own reading of *a step, an onset, then silence*
   * exists for the sentence the realm cannot judge, and this is what tells it
   * which case it is in. `null` — no candidate, a spell the realm lacks, a row
   * with no ability data — is *cannot say*, and only then does the sequence
   * stand as evidence. A `false` is a blessing landing behind a step, which is
   * what `c prev` did on 2026-09-12 and held the next step half a minute.
   */
  spellsHold(spells: readonly string[]): boolean | null {
    if (spells.length === 0 || !this.world) return null;
    const rows = spells.map((name) => this.world?.spellNamed(name) ?? null);
    if (rows.some((row) => row?.abilities === undefined)) return null;
    return rows.some((row) => holdsMovement(row));
  }

  /**
   * The room's own spell and what it does, for the ward kept up off the pack
   * (`WardSources.hazardAt`), or null where it casts nothing the reader could
   * follow.
   */
  hazardAt(room: RoomId): ReturnType<WardSources['hazardAt']> {
    const world = this.world;
    const found = world?.byId(room);
    if (world === undefined || found === undefined || found.spell === undefined) return null;
    const spell = world.spellById(found.spell);
    const hazard = spell?.hazard;
    return spell === null || spell === undefined || hazard === undefined ? null : { spell, hazard };
  }

  /**
   * How soon a room's lair makes its monsters again, for the rest next door
   * (`RestAwayPlanner.lairClock`): the one the wire timed, else the realm's
   * own, read the way `huntingGrounds` reads them. Null for a room with no
   * lair.
   */
  lairClock(room: RoomId): number | null {
    const world = this.world;
    const found = world?.byId(room);
    if (!world || !found?.lair) return null;
    const stated = respawnSeconds(
      found.delay ?? null,
      this.serverFamily,
      atSpeed(tuning().hunting, this.speed.multiplier)
    );
    return (
      this.clocks.lairClock([room], (id) => this.isLair(id), stated === null)?.seconds ?? stated
    );
  }

  /** What this session's refills come to for the simulator (`huntExtra.ts`), read only when `key` moves. */
  huntLearned(): HuntLearned {
    const isLair = (id: RoomId): boolean => this.isLair(id);
    const speed = this.speed.multiplier;
    return {
      key: `${this.clocks.timedKey()}|${speed}`,
      speed,
      seen: () =>
        this.clocks.refilling(isLair).flatMap((seen) => {
          const room = this.world?.byId(seen.room);
          if (room === undefined) return [];
          const { map, room: number, name, delay } = room;
          const at = { map, room: number, name };
          return [{ room: at, names: seen.names, seconds: seen.clock, delay: delay ?? null }];
        }),
      timed: () => this.clocks.timedLairs(isLair)
    };
  }

  /** Whether the world database states a lair in a room: what `RoomClocks` reads a lair clock over. */
  private isLair(room: RoomId): boolean {
    return this.world?.byId(room)?.lair !== undefined;
  }

  /**
   * The rooms next door the realm holds no lair and no resident in, plain
   * exits first and within them rooms no monster group reaches
   * (`WorldRoom.noFollow`; `RestAwayPlanner.neighbours`).
   */
  neighbours(room: RoomId): ReturnType<RestAwayPlanner['neighbours']> {
    const found = this.world?.byId(room);
    if (!found) return [];
    return found.exits
      .flatMap((exit) => {
        /*
         * **Never through a way that teleports.** The whole premise here
         * is *step next door, rest, step back*, and an exit whose cast
         * moves the character puts them somewhere the step back does not
         * undo — a maze, or the far side of the realm. The peek would
         * also be judging the wrong room: `l <direction>` describes the
         * room the exit table names, which is not where walking it ends
         * up. Both kinds are out, the draw for the stronger reason that
         * there is no one room to peek at.
         */
        const moves = exit.requirement?.spellEffect;
        if (moves === 'teleports' || moves === 'scatters') return [];
        const to = roomId(exit.map, exit.room);
        const next = this.world?.byId(to);
        if (!next || next.lair !== undefined || next.npcId !== undefined) return [];
        const direction = asDirection(exit.direction);
        if (direction === null) return [];
        const plain = exit.requirement === null;
        return [{ direction, to, name: next.name, plain, noFollow: next.noFollow === true }];
      })
      .sort((a, b) => Number(b.plain) - Number(a.plain) || Number(b.noFollow) - Number(a.noFollow))
      .map(({ direction, to, name }) => ({ direction, to, name }));
  }

  /**
   * A route between two rooms the character is standing in neither of
   * (`WalkerEvents.routeBetween`), priced by the traveller the walk it is
   * asked for is priced by.
   */
  routeBetween(
    from: RoomId,
    to: RoomId,
    kind: WalkKind,
    options: RouteOptions = {}
  ): Route | string {
    const traveller = this.travellerFor(kind, this.tracker.current, to);
    const way = this.legAs(from, to, traveller, options);
    if (way === null) return t('session.loop.noRealmData');
    return this.asRead(way, kind, options);
  }

  /** A planned way as its reader gets it: the fare it asks about, and each way's chance for its buttons (todo 23). */
  private asRead(way: Route, kind: WalkKind, options: RouteOptions): Route {
    const parts = options.alternatives === true ? this.runParts(this.tracker.current) : null;
    const read = this.asked(this.withFare(way, kind, options));
    return parts === null
      ? read
      : withChances(read, parts, oddsLevels(this.automationConfig.combat));
  }

  /**
   * A walk between two rooms (`routeBetween`) held to `ms` of the thread:
   * null where its searches ran past that (`Router.budgeted`), which the
   * route panel's read then has planned on the route worker (`routeReadAsk`).
   */
  routeWithin(from: RoomId, to: RoomId, options: RouteOptions, ms: number): Route | string | null {
    const world = this.world;
    if (!world) return this.routeBetween(from, to, 'walk', options);
    return world.budgeted(ms, () => this.routeBetween(from, to, 'walk', options));
  }

  /**
   * What a walk between two rooms is planned with off main's thread, as
   * plain data (`planRouteRead`): the traveller `routeBetween` plans a walk
   * with, its functions dropped, the figures they are rebuilt from there, the
   * purse, and the odds book as a table. Null while worldless.
   */
  routeReadAsk(from: RoomId, to: RoomId, options: RouteOptions): RouteReadAsk | null {
    return this.readAsk(from, to, options, this.travellerFor('walk', this.tracker.current, to));
  }

  private readAsk(
    from: RoomId,
    to: RoomId,
    options: RouteOptions,
    traveller: Traveller,
    /** A lap's leg, priced on the worker as `lapTraveller` prices it here. */
    lap = false
  ): RouteReadAsk | null {
    const state = this.tracker.current;
    const run = this.runParts(state, 'lairKnown');
    if (run === null) return null;
    const { name, online, inventory, vitals } = state;
    return {
      from,
      to,
      options,
      traveller: plainTraveller(traveller),
      purse: purseOf(state),
      figures: {
        character: {
          name,
          online,
          inventory,
          progress: { stealthSkill: state.progress.stealthSkill },
          vitals: { hp: vitals.hp, hpMax: vitals.hpMax }
        },
        family: this.serverFamily,
        weighing: this.weighing(state),
        came: this.clocks.everyWanderers(),
        sneak: run.movement.sneak,
        fights: this.combatOn(),
        roundSeconds: run.roundSeconds,
        stepMs: run.stepMs
      },
      odds: this.session.odds().table(),
      ...(lap ? { lap: true as const } : {})
    };
  }

  /**
   * A walk planned off main's thread, as `routeBetween` answers one: the
   * fights its plan found unrun are put to the odds book as a plan made here
   * would have put them, then the fare and the chances are read off the
   * character as it stands now.
   */
  routeReadDone(answer: RouteReadAnswer, options: RouteOptions): Route {
    putToBook(this.session.odds(), (id) => this.world?.byId(id), answer.owed);
    return this.asRead(answer.route, 'walk', options);
  }

  /**
   * What a walk's time to its destination is worked out with (`ArrivalReads`):
   * the weighing its rooms are read against, the round and the step at the
   * realm's speed, whether it fights, and how it rests. Null while worldless.
   */
  arrivalFigures(): ArrivalReading | null {
    if (!this.world) return null;
    const state = this.tracker.current;
    const ticks = atSpeed(tuning().hunting, this.speed.multiplier);
    const { hp, hpMax } = state.vitals;
    const { restBelow, restTo } = this.automationConfig.health;
    const { family, mageryType } = this.realmClass();
    const regen = regeneration(this.sheetOf(state), mageryType, family);
    const perSecond = restingHealthPerSecond(regen, ticks);
    return {
      family: this.serverFamily,
      weighing: this.weighing(state),
      roundSeconds: ticks.roundSeconds,
      stepMs: ticks.stepMs,
      fights: this.combatOn(),
      health: hp === null || hpMax === null ? null : { hp, hpMax, restBelow, restTo, perSecond }
    };
  }
}

/**
 * The character's figure for a stat a `testskill` names, or null where nothing
 * has said (todo 106). The words are `TextBlockPart.cs`'s own switch: `wisdom`
 * reads the sheet's Willpower, `magicresistance` its MR, `current_hp` the
 * health the statline last printed.
 */
function statFigure(state: CharacterState, stat: TbStat): number | null {
  const sheet = state.progress;
  switch (stat) {
    case 'intellect':
      return sheet.intellect;
    case 'strength':
      return sheet.strength;
    case 'health':
      return sheet.health;
    case 'charm':
      return sheet.charm;
    case 'agility':
      return sheet.agility;
    case 'wisdom':
      return sheet.willpower;
    case 'perception':
      return sheet.perception;
    case 'stealth':
      return sheet.stealthSkill;
    case 'picklocks':
      return sheet.picklocks;
    case 'traps':
      return sheet.traps;
    case 'thievery':
      return sheet.thievery;
    case 'spellcasting':
      return sheet.spellcasting;
    case 'tracking':
      return sheet.tracking;
    case 'magicresistance':
      return sheet.magicRes;
    case 'current_hp':
      return state.vitals.hp;
    default: {
      const never: never = stat;
      return never;
    }
  }
}

/**
 * How much the realm pays against what its database says, from every monster
 * a solo kill has priced (todo 70): the median of learned over stated, so one
 * odd monster does not move every estimate. With `ExpMulti` in the stated
 * figure (format 65) this is the realm's `XPMultiplier` (todo 48). 1, from no
 * monsters, before any kill the database can price.
 */
export function killExpScale(
  learned: ReadonlyMap<string, number>,
  world: Pick<WorldGraph, 'mob'>
): Omit<KillPay, 'share'> {
  const ratios: number[] = [];
  for (const [name, exp] of learned) {
    const stated = world.mob(name)?.experience;
    if (typeof stated === 'number' && stated > 0) ratios.push(exp / stated);
  }
  return { scale: median(ratios) ?? 1, monsters: ratios.length };
}

/** The keys of a keep-out-until map whose time has not come, the lapsed dropped from it. */
function stillKept<K>(until: Map<K, number>): K[] {
  const now = Date.now();
  for (const [key, at] of until) if (at <= now) until.delete(key);
  return [...until.keys()];
}
