/**
 * Everything a card reads, addressed to one character: the shown one, or one
 * whose float is pinned in view. The shown character keeps its own
 * callbacks; any other gets a bundle bound to it, built once and kept, since
 * every card is memoised and a closure per render defeats that.
 *
 * Out of `App` (todo 733); `cardElement` draws from it. See `mudengine-ui` ›
 * *The window redraws what changed*.
 */
import type { AcquireItem } from '../lib/acquire';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { CardChrome } from '../components/BentoCard';
import type { PortraitApi } from '../components/CharacterBadge';
import type { Inspect } from '../components/EntityName';
import type { GameMapApi } from '../components/GameMapCard';
import type { PlayerAsked } from '../components/PlayerFlyout';
import type { SupplyList } from '../components/SupplyControls';
import { useKeptWork, type KeptWork } from './useKeptWork';
import type { BuilderApi } from './useLoopBuilder';
import type { SessionView, ViewAsks } from './useSessionViews';
import type { MobTreatment } from '@shared/mobRules';
import type { AlertRule } from '@shared/notifications';
import { ZERO_METER, type Pressure, type StreamMeter } from './useStreamPressure';
import type { PinnedToolbar } from './useToolbarPins';
import { refusalSayer } from '../lib/heldNotices';
import { t } from '../lib/i18n';
import type { HuntPanelSlot } from '../lib/huntPanels';
import type { MonsterRuleDoor } from '../lib/monsterRule';
import type { LeftBehindActions } from '../lib/leftBehind';
import type { PartyRemovalActions } from '../lib/partyRows';
import type { HuntApi } from '../lib/huntPlanStore';
import type { StepRef } from '@shared/quests';
import { keptCellsLoader } from '../lib/mapCells';
import type { NameIndex } from '../lib/names';
import type { PopoverAnchor } from '../lib/popover';
import type { ToolbarSubject } from '../lib/toolbar';
import type { CharacterState } from '@shared/character';
import { tracedSwitches, type AppConfig, type RemotesConfig } from '@shared/config';
import { type SellRow, type SupplyItem } from '@shared/packConfig';
import { canRestore, type GearAction } from '@shared/gear';
import { stockCeiling, supplyFor, withSupply } from '@shared/supplies';
import type { Find } from '@shared/finds';
import type { WeeklyPort } from '../components/WeeklyShelf';
import type { GearPick } from '@shared/gearTrip';
import type { SellDesk } from '../lib/sellWords';
import type { RoomArtApi } from './useRoomArt';
import type { SharedControlApi } from './useShares';
import type { IpcApi, SessionId, SessionSummary } from '@shared/ipc';
import type { MapLoader } from '@shared/map';
import type { Discovery } from '@shared/memory';
import { movementOf } from '@shared/movement';
import { playerKey } from '@shared/players';
import type { LoadQuestReach } from '@shared/quests';
import type { RemoteName } from '@shared/remotes';
import { dialWaits, type TerminalSize } from '@shared/types';
import type { PartyShortChoice } from '@shared/walk';
import type { RoomId } from '@shared/world';
import type { ProfileReaders } from './useProfileReaders';
import type { VitalMarks } from '../lib/vitalMarks';

/**
 * Everything a card reads, gathered so one function draws a card for *any*
 * character — the shown one, or one whose float is pinned in view.
 */
export interface CardContext {
  session: SessionId;
  chrome: CardChrome;
  character: CharacterState;
  view: SessionView;
  inGame: boolean;
  thresholds: AppConfig['ui']['vitals'];
  /** How the Game Map card draws: the fight's zoom and the room picture's opacity. */
  gameView: Pick<AppConfig['gameView'], 'combatZoom' | 'roomArtOpacity'>;
  /** The Game Map card's calls, as the bridge itself, addressed by the card. */
  gameMapApi: GameMapApi;
  /**
   * Whether the Navigation card is worth the space it takes: something walked
   * or looped recently enough to still be news, or loops to start.
   */
  navigationVisible: boolean;
  size: TerminalSize;
  /** The throughput readout for this character — a store the Session card subscribes to. */
  meter: StreamMeter;
  quiet: boolean;
  ask(command: string): void;
  /** Asks the realm where this character stands, in the word main chooses (todo 811). */
  locate(): void;
  /**
   * A gear button, addressed at this character.
   *
   * Not `ask`: that takes a bare verb of at most eight lowercase letters and
   * no argument, which is exactly what lets it accept a string from here. Main
   * holds the pack, the loadout and the realm's word on what can be worn, so
   * what crosses is an action from a closed list. See `shared/gear.ts`.
   */
  gear(action: GearAction, item?: string): void;
  forget(discovery: Discovery): void;
  /** Strikes a find out of the realm's log. See `RoomCard`'s Finds face. */
  forgetFind(find: Pick<Find, 'room' | 'name'>): void;
  /**
   * A name clicked: the reference panel on it. Absent for a character not
   * shown, for `chooseOnMap`'s reason: the panel looks up the shown realm.
   */
  inspect?: Inspect;
  loadWearer(): ReturnType<IpcApi['wearer']>;
  loadMap: MapLoader;
  /** Rooms by name or `map/room`, on this character's realm. */
  searchRooms(query: string): ReturnType<IpcApi['searchRooms']>;
  /** The Map card's preview route between two rooms, priced for this character. */
  routeBetween(from: RoomId, to: RoomId): ReturnType<IpcApi['routeBetween']>;
  /** This character's walk under way, in the Map card's pages. */
  walkPages(): ReturnType<IpcApi['walkPages']>;
  /** A page of that walk the first answer left out. */
  walkPage(paging: number, index: number): ReturnType<IpcApi['walkPage']>;
  /** The rooms this character entered from step `from` on, for the Map card's trail. */
  walkedRooms(from: number): ReturnType<IpcApi['walkedRooms']>;
  /** The room pictures main holds, read and followed per character by the Room card. */
  roomArt: RoomArtApi;
  /** The art server's drawing of each character, read and followed by the Self card. */
  portraits: PortraitApi;
  /** Shows a character's drawing whole over the window. */
  viewPortrait(session: SessionId): void;
  /** What other players share with this character, read and followed by the Players card. */
  shares: SharedControlApi;
  lookupName(query: string): ReturnType<IpcApi['lookup']>;
  /** Null for a character not shown: the route panel is the shown one's. */
  chooseOnMap: ((map: number, room: number) => void) | null;
  /** *Acquire item* on an item card, for the shown character. Null for a pinned float's, for `chooseOnMap`'s reason. */
  acquireItem: AcquireItem | null;
  /**
   * A room pointed at on the map, and the pointer leaving it. Null for a
   * character not shown, for `chooseOnMap`'s reason: the panel asks that
   * character's realm and a float belongs to somebody else.
   */
  peekRoom: ((room: RoomId, at: SVGGElement, settled: boolean) => void) | null;
  endPeek: (() => void) | null;
  /** The same panel from a `map/room` string, which is how the realm writes it. Null with `chooseOnMap`. */
  goToRoom: ((room: string) => void) | null;
  /**
   * The realm's quest book, **addressed** and asked for by the card itself.
   *
   * Data rather than a call was the first shape, and it was the one thing in
   * this object that was not addressed: a pinned float belonging to a
   * character on another `world.database` listed the *shown* character's
   * quests, and the card then wrote that realm's quest ids into this
   * character's hidden-and-ranked store. Every other world query here is a
   * bound call for exactly that reason.
   */
  loadQuests(): ReturnType<IpcApi['questBook']>;
  /**
   * The order the step this character is on fetches its items in — addressed
   * for the book's own reason, and because the walk starts where *this*
   * character is standing and is priced against what it can get through.
   */
  loadErrand(step: StepRef): ReturnType<IpcApi['questErrand']>;
  /** The plan to reach one step, from where this character stands — addressed, like the errand. */
  loadPlan(step: StepRef, marked: number | null): ReturnType<IpcApi['questPlan']>;
  /** The level wall on the way to each quest's next reward (todo 132), addressed like the plan. */
  loadReach: LoadQuestReach;
  /** Run that plan (todo 102), and stop it. Addressed like the plan. */
  runPlan(
    step: StepRef,
    marked: number | null,
    party: readonly string[]
  ): ReturnType<IpcApi['questRun']>;
  stopRun(): void;
  /** The weekly quests' plan and run, addressed like the plan. */
  weekly: WeeklyPort;
  /** The hunting planner's asks, as the bridge itself: the card's store addresses them. */
  huntApi: HuntApi;
  /** Which of the Hunting card's panels is open, and the opener. */
  huntPanel: HuntPanelSlot;
  /** The Gear card's slots, its trip planned, walked or run, and stopped — addressed, like the book. */
  loadGear(): ReturnType<IpcApi['gearChoices']>;
  loadBlessItems(): ReturnType<IpcApi['gearBlessItems']>;
  loadScrolls(): ReturnType<IpcApi['gearScrolls']>;
  planGear(picks: GearPick[]): ReturnType<IpcApi['gearPlan']>;
  goGear(picks: GearPick[], run: boolean): ReturnType<IpcApi['gearTrip']>;
  stopGear(): void;
  /** The Inventory card's Sell face: its rows, the plan, the run and its stop, addressed like the Gear card's. */
  sell: SellDesk;
  /** Opens the builder on the rooms of a lair the Hunting card has open, named; the shown character's only. */
  createHunt: ((rooms: readonly RoomId[], name: string) => void) | null;
  /**
   * When the configuration last reloaded, so the book is asked for again.
   *
   * A character can be pointed at a different realm by an edit to the options
   * file, and `loadedAt` is what moves when it is. The same number for every
   * session, because the file is one file.
   */
  realmAt: number;
  /**
   * The loop builder's calls, addressed at the shown character — it plans
   * on that realm and files into that scope — and null on a pinned float,
   * where the card is not drawn at all rather than drawn for the wrong one.
   */
  builder: BuilderApi | null;
  /** Bring the builder out, from the Map card's own action. Null with `builder`. */
  openBuilder: (() => void) | null;
  /** Re-base the Combat Stats card to this character's totals as they stand. */
  resetStats(): void;
  /** The Talk card's scroll up: this character's conversation before line `before`. */
  earlierTalk(before: number): void;
  /**
   * The Navigation card's transport. `startMoving` takes the picker's choice,
   * or null where there is none; `loops` is the character's own list to pick
   * from — null on a pinned float, whose list belongs to the shown character.
   */
  loops: ReadonlyArray<{ name: string; stops: number }> | null;
  startMoving(loop: string | null): void;
  stopMoving(): void;
  /** Walk on without the party the walk is waiting for, addressed at this card's character. */
  walkOnWithoutParty(): void;
  answerPartyShort(choice: PartyShortChoice): void;
  /** The Party card's remove button and its undo, addressed at this card's character. */
  partyRemoval: PartyRemovalActions;
  /** The Inventory card's Left Behind face, addressed at this card's character. */
  leftBehind: LeftBehindActions;
  /** Treat a monster one way on this card's character's realm, or take its row out (todo 817). */
  treatMonster(name: string, treat: MobTreatment | null): void;
  /** This card's character's monster rules, for a monster's Settings face. */
  rules: MonsterRuleDoor;
  /** The alert rows in force, for the bell on a boss's regen time (`bossBell`). */
  alertRules: readonly AlertRule[];
  startLoop(name: string): void;
  reverseLoop(): void;
  /** Whose Player flyout is open from one of this character's listings, lower-cased, or null. */
  subject: string | null;
  /** The console's name index for this character, or null before the realm's names arrive. */
  nameIndex: NameIndex | null;
  /** A name clicked on the Realm or Players card, and where, for the flyout to open beside. */
  selectPlayer(name: string, anchor: PopoverAnchor): void;
  /** A gang's name clicked, and where, for the Gang flyout to open beside. */
  selectGang(name: string, anchor: PopoverAnchor): void;
  /** This character's resolved `automation.remotes`, for the Gang card. */
  remotes: RemotesConfig;
  /** The toolbar: this character's own switches, and what its buttons do. */
  toolbar: ToolbarSubject;
  /** Which toolbar buttons are on the row, and the control that moves one. */
  toolbarPinned: ReadonlySet<string>;
  pinToolbarButton(id: string): void;
  /** The gang's whole list, and whether the gangpath is answered on. */
  setGangRemotes(remotes: RemoteName[]): void;
  setGangpath(on: boolean): void;
  /**
   * This character's supplies list and the write, for the Self card and the
   * item panel — resolved per character like `remotes`, and addressed.
   */
  supplies: SupplyList;
  /** The tab's own name for the character, for the Self card before the sheet prints. */
  profileName: string;
  /** Run and Rest from the character's own file, for the marks on its health. */
  vitalMarks: VitalMarks;
  onSend?(line: string): void;
  /** A talk-box line of several commands, and dropping what is left of one; addressed. */
  onMacro(line: string): void;
  dropMacro(): void;
  /** A sentence in this character's console, kept until that console is there. */
  say(message: string): void;
  /** This character's unsent typing, kept while its tab is away. */
  kept: KeptWork;
}

/**
 * The addressed callbacks a card receives — the always-addressed ones (`gear`,
 * `selectPlayer`, the gang writes) and every one a pinned float gets in place
 * of the shown character's. Built once per character and cached (`boundFor`),
 * because every card is memoised and a fresh closure per render defeats that
 * wholesale — which was most of what a state flush cost.
 */
export interface AddressedActions {
  ask(command: string): void;
  locate(): void;
  forget(discovery: Discovery): void;
  forgetFind(find: Pick<Find, 'room' | 'name'>): void;
  gear(action: GearAction, item?: string): void;
  loadWearer(): ReturnType<IpcApi['wearer']>;
  loadMap: MapLoader;
  /** Rooms by name or `map/room`, on this character's realm. */
  searchRooms(query: string): ReturnType<IpcApi['searchRooms']>;
  /** The Map card's preview route between two rooms, priced for this character. */
  routeBetween(from: RoomId, to: RoomId): ReturnType<IpcApi['routeBetween']>;
  /** This character's walk under way, in the Map card's pages. */
  walkPages(): ReturnType<IpcApi['walkPages']>;
  /** A page of that walk the first answer left out. */
  walkPage(paging: number, index: number): ReturnType<IpcApi['walkPage']>;
  /** The rooms this character entered from step `from` on, for the Map card's trail. */
  walkedRooms(from: number): ReturnType<IpcApi['walkedRooms']>;
  lookupName(query: string): ReturnType<IpcApi['lookup']>;
  loadQuests(): ReturnType<IpcApi['questBook']>;
  loadErrand(step: StepRef): ReturnType<IpcApi['questErrand']>;
  loadPlan(step: StepRef, marked: number | null): ReturnType<IpcApi['questPlan']>;
  loadReach: LoadQuestReach;
  runPlan(
    step: StepRef,
    marked: number | null,
    party: readonly string[]
  ): ReturnType<IpcApi['questRun']>;
  stopRun(): void;
  /** The weekly quests' plan and run, addressed like the plan. */
  weekly: WeeklyPort;
  loadGear(): ReturnType<IpcApi['gearChoices']>;
  loadBlessItems(): ReturnType<IpcApi['gearBlessItems']>;
  loadScrolls(): ReturnType<IpcApi['gearScrolls']>;
  planGear(picks: GearPick[]): ReturnType<IpcApi['gearPlan']>;
  goGear(picks: GearPick[], run: boolean): ReturnType<IpcApi['gearTrip']>;
  stopGear(): void;
  sell: SellDesk;
  startMoving(loop: string | null): void;
  stopMoving(): void;
  walkOnWithoutParty(): void;
  answerPartyShort(choice: PartyShortChoice): void;
  partyRemoval: PartyRemovalActions;
  leftBehind: LeftBehindActions;
  treatMonster(name: string, treat: MobTreatment | null): void;
  rules: MonsterRuleDoor;
  /** Re-base the Combat Stats card to this character's totals as they stand. */
  resetStats(): void;
  earlierTalk(before: number): void;
  startLoop(name: string): void;
  reverseLoop(): void;
  selectPlayer(name: string, anchor: PopoverAnchor): void;
  selectGang(name: string, anchor: PopoverAnchor): void;
  setGangRemotes(remotes: RemoteName[]): void;
  setGangpath(on: boolean): void;
  setSupplies(items: SupplyItem[]): void;
  setAutoDrop(item: string, on: boolean): void;
  setAutoSell(item: string, keep: number | null): void;
  send(line: string): void;
  macro(line: string): void;
  dropMacro(): void;
  say(message: string): void;
}

/** The bridge calls a card makes, each addressed at one character. */
export type CardApi = Pick<
  IpcApi,
  | 'ask'
  | 'locate'
  | 'forget'
  | 'forgetFind'
  | 'gear'
  | 'wearer'
  | 'localMap'
  | 'searchRooms'
  | 'routeBetween'
  | 'walkPages'
  | 'walkPage'
  | 'walkedRooms'
  | 'roomArt'
  | 'onRoomArt'
  | keyof GameMapApi
  | 'portrait'
  | 'onPortrait'
  | 'shares'
  | 'onShares'
  | 'controlOpen'
  | 'lookup'
  | 'questBook'
  | 'questErrand'
  | 'questPlan'
  | 'questReach'
  | 'questRun'
  | 'questStop'
  | 'weeklyPlan'
  | 'weeklyRun'
  | keyof HuntApi
  | 'gearChoices'
  | 'gearBlessItems'
  | 'gearScrolls'
  | 'gearPlan'
  | 'gearTrip'
  | 'gearStop'
  | 'sellChoices'
  | 'sellPlan'
  | 'sellRun'
  | 'sellStop'
  | 'stopMoving'
  | 'walkOnWithoutParty'
  | 'answerPartyShort'
  | 'removeFromParty'
  | 'undoPartyRemoval'
  | 'removeLeftBehind'
  | 'undoLeftBehind'
  | 'treatMonster'
  | 'monsterRule'
  | 'setMonsterRule'
  | 'gearSetChoices'
  | 'startLoop'
  | 'reverseLoop'
  | 'setGangRemotes'
  | 'setRemoteGangpath'
  | 'setSupplies'
  | 'setAutoDrop'
  | 'setAutoSell'
  | 'supplyCounters'
  | 'input'
  | 'macro'
  | 'dropMacro'
  | 'setAutomationSwitch'
>;

/** The shown character's own controls, which a pinned float never borrows. */
type Shown<K extends keyof CardContext> = { [P in K]-?: NonNullable<CardContext[P]> };

/** What the contexts are built from, all of it `App`'s. */
export interface CardContextInputs
  extends
    Pick<
      CardContext,
      | 'navigationVisible'
      | 'size'
      | 'meter'
      | 'realmAt'
      | 'ask'
      | 'forget'
      | 'loadWearer'
      | 'loadMap'
      | 'lookupName'
      | 'startMoving'
      | 'stopMoving'
      | 'startLoop'
      | 'reverseLoop'
      | 'huntPanel'
      | 'viewPortrait'
    >,
    Shown<
      | 'inspect'
      | 'goToRoom'
      | 'chooseOnMap'
      | 'acquireItem'
      | 'peekRoom'
      | 'endPeek'
      | 'createHunt'
      | 'builder'
      | 'openBuilder'
      | 'loops'
    > {
  api: CardApi;
  /** The vital bars' thresholds and the game view's map options, from the options file. */
  config: { ui: Pick<AppConfig['ui'], 'vitals' | 'alerts'>; gameView: CardContext['gameView'] };
  /** The character on screen. */
  session: SessionId;
  /** The roster: a closed character's bundle goes with it. */
  sessions: readonly Pick<SessionSummary, 'id'>[];
  pressure: Pressure;
  /** The open Player flyout, whose subject a listing marks. */
  flyout: Pick<PlayerAsked, 'session' | 'name'> | null;
  nameIndexes: Readonly<Record<SessionId, NameIndex>>;
  toolbarPins: PinnedToolbar;
  /** Each character's own resolved settings, off its profile. */
  readers: Pick<
    ProfileReaders,
    'remotesFor' | 'suppliesFor' | 'dropFor' | 'sellFor' | 'profileNameFor' | 'marksFor'
  >;
  /** The Loops modal, which is the shown character's. */
  openLoops(): void;
  /** The Search the area dialog, which is the shown character's too. */
  openAreaSearch(): void;
  /** The route panel opened or closed, as `Ctrl/Cmd G` does; the shown character's too. */
  openRoute(): void;
  dial(id: SessionId): void;
  hangUp(id: SessionId): void;
  /** A sentence in a character's console, kept until that console is there. */
  say(message: string, session: SessionId): void;
  startMovingIn(sid: SessionId, loop: string | null, confirmed: number | null): void;
  stepBackIn(sid: SessionId, confirmed: number | null): void;
  selectPlayer(sid: SessionId, name: string, anchor: PopoverAnchor): void;
  selectGang(sid: SessionId, name: string, anchor: PopoverAnchor): void;
  cardAsks: ViewAsks;
}

export interface CardContexts {
  contextFor(sid: SessionId, v: SessionView, chrome: CardChrome): CardContext;
  /** One character's toolbar, for the cards and the phone's control sheet. */
  toolbarFor(sid: SessionId, v: SessionView): ToolbarSubject;
  /** One character's supplies and drop lists with their writes, held while the lists are. */
  suppliesBundle(sid: SessionId): SupplyList;
  /** One character's kept typing, for the game view's talk panel. */
  keptFor(sid: SessionId): KeptWork;
}

export function useCardContext({
  api,
  session,
  sessions,
  config,
  navigationVisible,
  size,
  meter,
  pressure,
  realmAt,
  flyout,
  nameIndexes,
  loops,
  toolbarPins,
  readers: { remotesFor, suppliesFor, dropFor, sellFor, profileNameFor, marksFor },
  ask,
  forget,
  inspect,
  loadWearer,
  loadMap,
  lookupName,
  chooseOnMap,
  acquireItem,
  peekRoom,
  endPeek,
  goToRoom,
  huntPanel,
  createHunt,
  viewPortrait,
  builder,
  openBuilder,
  startMoving,
  stopMoving,
  startLoop,
  reverseLoop,
  openLoops,
  openAreaSearch,
  openRoute,
  dial,
  hangUp,
  say,
  startMovingIn,
  stepBackIn,
  selectPlayer,
  selectGang,
  cardAsks
}: CardContextInputs): CardContexts {
  const thresholds = config.ui.vitals;
  const alertRules = config.ui.alerts.rules;
  const { gameView } = config;
  /*
   * Read through refs by the cached bundles below, so a bundle built on the
   * first render cannot hold a stale flyout opener or refusal reporter.
   */
  const selectPlayerRef = useRef(selectPlayer);
  selectPlayerRef.current = selectPlayer;
  const selectGangRef = useRef(selectGang);
  selectGangRef.current = selectGang;
  const sayRef = useRef(say);
  sayRef.current = say;
  const sayRefusal = useMemo(
    () => refusalSayer((message, sid) => sayRef.current(message, sid)),
    []
  );
  const startMovingRef = useRef(startMovingIn);
  startMovingRef.current = startMovingIn;

  const cardAsksRef = useRef(cardAsks);
  cardAsksRef.current = cardAsks;

  const keptFor = useKeptWork(sessions);

  /**
   * The addressed callbacks for one character, built once and kept.
   *
   * `contextFor` used to write these inline, which handed every card a fresh
   * function per prop per render — and a memoised card whose props never
   * compare equal is not memoised at all. Everything captured is either the
   * bridge and the id, which never change, or read through a ref.
   */
  const boundCache = useRef(new Map<SessionId, AddressedActions>());
  const boundFor = useCallback(
    (sid: SessionId): AddressedActions => {
      const cached = boundCache.current.get(sid);
      if (cached) return cached;
      /** An answer handed on to the card that asked, its refusal said in the console too. */
      const saidToo = <T extends string | null>(asked: Promise<T>): Promise<T> =>
        asked.then((refused) => {
          sayRefusal(sid)(refused);
          return refused;
        });
      const bound: AddressedActions = {
        ask: (command) => void api.ask(sid, command),
        locate: () => void api.locate(sid),
        forget: (discovery) => void api.forget(sid, discovery),
        forgetFind: (find) => void api.forgetFind(sid, find),
        gear: (action, item) => void api.gear(sid, action, item),
        loadWearer: () => api.wearer(sid),
        loadMap: keptCellsLoader((map, room, ask) => api.localMap(sid, map, room, ask)),
        searchRooms: (query) => api.searchRooms(sid, query),
        routeBetween: (from, to) => api.routeBetween(sid, from, to),
        walkPages: () => api.walkPages(sid),
        walkPage: (paging, index) => api.walkPage(sid, paging, index),
        walkedRooms: (from) => api.walkedRooms(sid, from),
        lookupName: (query) => api.lookup(sid, query),
        loadQuests: () => api.questBook(sid),
        loadErrand: (step) => api.questErrand(sid, step),
        loadPlan: (step, marked) => api.questPlan(sid, step, marked),
        loadReach: (marks) => api.questReach(sid, marks),
        runPlan: (step, marked, party) => api.questRun(sid, step, marked, party),
        stopRun: () => void api.questStop(sid),
        weekly: {
          plan: (name) => api.weeklyPlan(sid, name),
          run: (name, party) => api.weeklyRun(sid, name, party)
        },
        loadGear: () => api.gearChoices(sid),
        loadBlessItems: () => api.gearBlessItems(sid),
        loadScrolls: () => api.gearScrolls(sid),
        planGear: (picks) => api.gearPlan(sid, picks),
        goGear: (picks, run) => saidToo(api.gearTrip(sid, picks, run)),
        stopGear: () => void api.gearStop(sid),
        sell: {
          load: () => api.sellChoices(sid),
          plan: (picks) => api.sellPlan(sid, picks),
          go: (picks) => saidToo(api.sellRun(sid, picks)),
          stop: () => void api.sellStop(sid),
          search: () => void api.ask(sid, 'search')
        },
        startMoving: (loop) => startMovingRef.current(sid, loop, null),
        stopMoving: () => void api.stopMoving(sid),
        walkOnWithoutParty: () => void api.walkOnWithoutParty(sid),
        answerPartyShort: (choice) => void api.answerPartyShort(sid, choice),
        partyRemoval: {
          remove: (who) => void api.removeFromParty(sid, who).then(sayRefusal(sid)),
          undo: (who) => void api.undoPartyRemoval(sid, who).then(sayRefusal(sid))
        },
        leftBehind: {
          remove: (key, item) => saidToo(api.removeLeftBehind(sid, key, item)),
          undo: (key, item) => saidToo(api.undoLeftBehind(sid, key, item))
        },
        treatMonster: (name, treat) =>
          void api.treatMonster(sid, name, treat).then((refused) => sayRefusal(sid)(refused)),
        rules: { session: sid, api },
        // Through a ref like `selectPlayer` beside it: this one changes the
        // window's state rather than sending anything, and the bound object has to
        // stay the same object across renders or every card's memo is defeated.
        resetStats: () => cardAsksRef.current.resetStats(sid),
        earlierTalk: (before) => cardAsksRef.current.earlierTalk(sid, before),
        startLoop: (name) =>
          void api.startLoop(sid, name).then((refused) => sayRefusal(sid)(refused)),
        reverseLoop: () => void api.reverseLoop(sid).then((refused) => sayRefusal(sid)(refused)),
        selectPlayer: (name, anchor) => selectPlayerRef.current(sid, name, anchor),
        selectGang: (name, anchor) => selectGangRef.current(sid, name, anchor),
        setGangRemotes: (remotes) => void api.setGangRemotes(sid, remotes),
        setGangpath: (on) => void api.setRemoteGangpath(sid, on),
        setSupplies: (items) =>
          void api.setSupplies(sid, items).then((refused) => sayRefusal(sid)(refused)),
        // Main says both the change and a refusal in the console (`Invoke.setAutoDrop`).
        setAutoDrop: (item, on) => void api.setAutoDrop(sid, item, on),
        setAutoSell: (item, keep) => void api.setAutoSell(sid, item, keep),
        // `api.input`, as typing it would: main assembles it into a command there,
        // so the tracker sees it, a walk stops, the capture records it and a
        // password is redacted. Addressed at `sid`, the card's own character.
        send: (line) => void api.input(sid, `${line}\r`),
        macro: (line) => api.macro(sid, line),
        dropMacro: () => api.dropMacro(sid),
        say: (message) => sayRef.current(message, sid)
      };
      boundCache.current.set(sid, bound);
      return bound;
    },
    [api, sayRefusal]
  );

  // A closed character's bundle must not linger for ever; the roster is the
  // authority on who is loaded.
  useEffect(() => {
    const keep = new Set(sessions.map((entry) => entry.id));
    for (const sid of boundCache.current.keys()) {
      if (!keep.has(sid)) boundCache.current.delete(sid);
    }
  }, [sessions]);

  /**
   * The supplies list and its writer as one object, kept for as long as the
   * list is.
   *
   * `contextFor` built `{ items, save }` inline, which handed the Self card
   * and the reference panel a fresh object on every render of the window —
   * and a memoised card whose props never compare equal is not memoised at
   * all. Measured with `npm run profile:ui` (2026-09-04): it was one of the
   * two props re-rendering a card on every commit, idle included.
   */
  const suppliesCache = useRef(
    new Map<
      SessionId,
      {
        items: SupplyItem[];
        dropped: string[];
        sold: SellRow[];
        save: AddressedActions['setSupplies'];
        bundle: SupplyList;
        /** The last list written, until the next list arrives. */
        written: SupplyItem[] | null;
      }
    >()
  );
  const suppliesBundle = useCallback(
    (sid: SessionId): SupplyList => {
      const items = suppliesFor(sid);
      const dropped = dropFor(sid);
      const sold = sellFor(sid);
      const { setSupplies: save, setAutoDrop, setAutoSell } = boundFor(sid);
      const cached = suppliesCache.current.get(sid);
      if (
        cached &&
        cached.items === items &&
        cached.dropped === dropped &&
        cached.sold === sold &&
        cached.save === save
      ) {
        return cached.bundle;
      }
      // Auto-drop and Auto-sell on take the row off supplies in main's same write;
      // a later edit here must not put it back from the list this window last wrote.
      const unsupplied = (name: string): void => {
        const entry = suppliesCache.current.get(sid);
        if (entry?.written) entry.written = withSupply(entry.written, name, null);
      };
      const bundle: SupplyList = {
        items,
        dropped,
        sold,
        // Main says the change and a refusal in the console (`Invoke.setAutoSell`).
        autoSell: (name, keep) => {
          if (keep !== null) unsupplied(name);
          setAutoSell(name, keep);
        },
        autoDrop: (name, on) => {
          if (on) unsupplied(name);
          setAutoDrop(name, on);
        },
        // The newest list and not this bundle's: a count field closed after a
        // row was removed holds the bundle from before the removal, and Max
        // committed before Min's write comes back would put the old Min back.
        edit: (name, change) => {
          const entry = suppliesCache.current.get(sid);
          const newest = entry?.written ?? entry?.items ?? items;
          const current = supplyFor(newest, name);
          const next = change(current);
          if (next === current) return;
          // A Max typed under Min is kept at Min, and said (todo 149).
          if (
            next !== null &&
            next.max !== (current?.max ?? 0) &&
            stockCeiling(next) !== next.max
          ) {
            sayRefusal(sid)(t('cards.self.supplies.maxRaised', { item: next.name, min: next.min }));
          }
          const list = withSupply(newest, name, next);
          if (entry) entry.written = list;
          save(list);
        },
        counters: () => api.supplyCounters(sid)
      };
      suppliesCache.current.set(sid, { items, dropped, sold, save, bundle, written: null });
      return bundle;
    },
    [api, boundFor, dropFor, sellFor, sayRefusal, suppliesFor]
  );

  /**
   * The toolbar for one character: its own switches, and what its buttons do.
   * The cards' and the phone's control sheet's, so the two cannot disagree.
   * Rebuilt per call: the subject embeds live state.
   */
  const toolbarFor = useCallback(
    (sid: SessionId, v: SessionView): ToolbarSubject => {
      const shown = sid === session;
      return {
        switches: tracedSwitches(v.automation.file, v.automation.held),
        combatPaused: v.automation.combatPaused,
        connected: v.state.phase === 'connected',
        // The same reading the cards' `inGame` makes: every card stays
        // through a hang-up, and only what would send a command greys.
        inRealm: v.character.phase === 'in-game',
        dialWaits: dialWaits(v.state.phase),
        // One reading of the two progresses, shared with the Navigation
        // card, so the button and the card cannot disagree about whether
        // this character is going anywhere.
        movement: movementOf(v.walk, v.loop),
        // Lit while any slot is recorded; a press with nothing off says so (todo 18).
        canRestoreGear: canRestore(v.character.loadout),
        restoreGear: () => void api.gear(sid, 'restore'),
        setSwitch: (name, on) => void api.setAutomationSwitch(sid, name, on).then(sayRefusal(sid)),
        connect: () => dial(sid),
        disconnect: () => hangUp(sid),
        // The picker is the card's; the toolbar presses play on whatever
        // this character was last walking.
        startMoving: () => startMovingIn(sid, null, null),
        stopMoving: shown ? stopMoving : () => void api.stopMoving(sid),
        stepBack: () => stepBackIn(sid, null),
        /*
         * The modal is the shown character's, like the route panel: it files
         * into a scope and starts a loop, and both are addressed at whoever
         * it was opened for. On a pinned float the button opens it for the
         * character on screen rather than for the float's own — so it is
         * `null` there and the button is not drawn, which is the rule a
         * control bound to nowhere already follows in this client.
         */
        openLoops: shown ? openLoops : null,
        openBuilder: shown ? openBuilder : null,
        openAreaSearch: shown ? openAreaSearch : null,
        openRoute: shown ? openRoute : null
      };
    },
    [
      api,
      dial,
      hangUp,
      sayRefusal,
      session,
      startMovingIn,
      stopMoving,
      stepBackIn,
      openLoops,
      openBuilder,
      openAreaSearch,
      openRoute
    ]
  );

  /**
   * Everything a card reads, addressed to one character.
   *
   * One builder for the shown character's cards and for another character's
   * pinned floats, so a field added for one cannot be forgotten for the other
   * — `view.loop` went stale in exactly that gap. The shown character keeps
   * the behaviours a float must not borrow: the route panel (it plans for the
   * shown realm), the throughput meter (it reports the character being
   * watched), the Navigation card's put-away timer, and the stop controls that hand
   * the caret back.
   *
   * Every function handed out here is identity-stable — the shown character's
   * own callbacks, or the cached bundle — because the cards are memoised. The
   * one exception is `toolbar`: its subject embeds live state and is rebuilt
   * per render, which is why `ToolbarCard` is deliberately not memoised.
   */
  const contextFor = useCallback(
    (sid: SessionId, v: SessionView, chrome: CardChrome): CardContext => {
      const shown = sid === session;
      const bound = boundFor(sid);
      return {
        session: sid,
        chrome,
        character: v.character,
        view: v,
        inGame: v.character.phase === 'in-game',
        thresholds,
        gameView,
        gameMapApi: api,
        navigationVisible: shown
          ? navigationVisible
          : v.walk.status !== 'idle' || v.loop.status !== 'idle',
        size,
        meter: shown ? meter : ZERO_METER,
        quiet: pressure === 'high',
        ask: shown ? ask : bound.ask,
        locate: bound.locate,
        forget: shown ? forget : bound.forget,
        forgetFind: bound.forgetFind,
        inspect: shown ? inspect : undefined,
        gear: bound.gear,
        loadWearer: shown ? loadWearer : bound.loadWearer,
        loadMap: shown ? loadMap : bound.loadMap,
        searchRooms: bound.searchRooms,
        routeBetween: bound.routeBetween,
        walkPages: bound.walkPages,
        walkPage: bound.walkPage,
        walkedRooms: bound.walkedRooms,
        // The bridge itself: the session is the card's, and the bridge never changes.
        roomArt: api,
        portraits: api,
        viewPortrait,
        shares: api,
        lookupName: shown ? lookupName : bound.lookupName,
        chooseOnMap: shown ? chooseOnMap : null,
        acquireItem: shown ? acquireItem : null,
        peekRoom: shown ? peekRoom : null,
        endPeek: shown ? endPeek : null,
        goToRoom: shown ? goToRoom : null,
        loadQuests: bound.loadQuests,
        loadErrand: bound.loadErrand,
        loadPlan: bound.loadPlan,
        loadReach: bound.loadReach,
        runPlan: bound.runPlan,
        stopRun: bound.stopRun,
        weekly: bound.weekly,
        huntApi: api,
        huntPanel,
        loadGear: bound.loadGear,
        loadBlessItems: bound.loadBlessItems,
        loadScrolls: bound.loadScrolls,
        planGear: bound.planGear,
        goGear: bound.goGear,
        stopGear: bound.stopGear,
        sell: bound.sell,
        createHunt: shown ? createHunt : null,
        realmAt,
        builder: shown ? builder : null,
        openBuilder: shown ? openBuilder : null,
        startMoving: shown ? startMoving : bound.startMoving,
        stopMoving: shown ? stopMoving : bound.stopMoving,
        walkOnWithoutParty: bound.walkOnWithoutParty,
        answerPartyShort: bound.answerPartyShort,
        partyRemoval: bound.partyRemoval,
        leftBehind: bound.leftBehind,
        treatMonster: bound.treatMonster,
        rules: bound.rules,
        alertRules,
        // Addressed always: a pinned float's Reset re-bases that character's
        // card, never the one being watched.
        resetStats: bound.resetStats,
        earlierTalk: bound.earlierTalk,
        // The shown character's list is the only one the renderer holds; a
        // float's own loops are not asked for, so it offers no picker.
        loops: shown ? loops : null,
        startLoop: shown ? startLoop : bound.startLoop,
        reverseLoop: shown ? reverseLoop : bound.reverseLoop,
        subject: flyout !== null && flyout.session === sid ? playerKey(flyout.name) : null,
        selectPlayer: bound.selectPlayer,
        selectGang: bound.selectGang,
        /*
         * Addressed at `sid`, never at the shown character, for the reason
         * every other addressed field here is: a pinned float belongs to
         * somebody else, and a Gang card that wrote the shown character's
         * permissions would hand a stranger the wrong character's gang.
         */
        remotes: remotesFor(sid),
        setGangRemotes: bound.setGangRemotes,
        setGangpath: bound.setGangpath,
        supplies: suppliesBundle(sid),
        profileName: profileNameFor(sid),
        vitalMarks: marksFor(sid),
        /*
         * Addressed like everything else here. A pinned float's toolbar
         * belongs to its own character — a master switch that turned
         * automation off on whoever happened to be on screen would be the
         * exact failure the tab rail's dial button records, applied to a row
         * of eight buttons at once.
         */
        toolbar: toolbarFor(sid, v),
        // Per client, not per character: which buttons somebody keeps to hand
        // is a fact about the person at the keyboard, so every character's
        // toolbar draws the same row with its own answers on it.
        toolbarPinned: toolbarPins.pinned,
        pinToolbarButton: toolbarPins.toggle,
        nameIndex: nameIndexes[sid] ?? null,
        onSend: bound.send,
        onMacro: bound.macro,
        dropMacro: bound.dropMacro,
        say: bound.say,
        kept: keptFor(sid)
      };
    },
    [
      api,
      ask,
      boundFor,
      keptFor,
      builder,
      meter,
      chooseOnMap,
      acquireItem,
      goToRoom,
      openBuilder,
      profileNameFor,
      marksFor,
      suppliesBundle,
      thresholds,
      alertRules,
      gameView,
      forget,
      inspect,
      loadWearer,
      loadMap,
      flyout,
      lookupName,
      pressure,
      remotesFor,
      toolbarPins,
      toolbarFor,
      selectPlayer,
      session,
      size,
      startMoving,
      stopMoving,
      navigationVisible,
      loops,
      startLoop,
      reverseLoop,
      // Read above like the rest: now that `toolbarPins` holds still, a value
      // left off this list is a stale closure a card acts on (todo 761).
      nameIndexes,
      realmAt,
      peekRoom,
      endPeek,
      huntPanel,
      createHunt,
      viewPortrait
    ]
  );

  return { contextFor, toolbarFor, suppliesBundle, keptFor };
}
