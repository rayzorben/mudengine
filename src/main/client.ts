/**
 * The client: every session, every store, the realm data and every handler
 * behind `IpcApi` — built once by `startClient`, for whichever host
 * `src/main/index.ts` chose.
 *
 * Responsibilities are deliberately narrow: own one `SessionHost`, and bridge
 * it to the renderer over the typed IPC contract in `@shared/ipc`. No
 * parsing, no game logic — and, since 2026-09-07, **no `electron`**: what a
 * desktop window, a file manager, a native picker or a clipboard is has to be
 * asked of the `Host` (`host/Host.ts`), because the same client is served to
 * a browser tab (`host/WebHost.ts`) where none of those exist. A host that
 * cannot do something says so, and every refusal below is worded for the
 * window that will show it.
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { ConfigStore } from './config/ConfigStore';
import { RefusedEntries } from './config/RefusedEntries';
import { reconcileWithTemplate } from './config/reconcile';
import { InternalStore } from './config/InternalStore';
import { seedServers } from './config/shippedRealms';
import { setTuning, tuning } from './app/tuning';
import { ProfileStore, type ProfileSnapshot } from './config/ProfileStore';
import { ServerStore } from './config/ServerStore';
import { LoopStore } from './config/LoopStore';
import {
  SettingsEditor,
  type SettingsEditorOptions,
  type SettingsStores
} from './config/SettingsEditor';
import { routeFiles } from './config/HeldFiles';
import type { EditResult } from './config/YamlFile';
import { LoopCatalogue } from './config/LoopCatalogue';
import { MegamudMonsters } from './config/MegamudMonsters';
import { SaneDefaultsFile } from './config/SaneDefaultsFile';
import { handleMonsterRules } from './handlers/monsterRuleHandlers';
import { handleLeftBehind } from './handlers/leftBehindHandlers';
import { handlePartyMoves } from './handlers/partyHandlers';
import { ShippedList } from './config/ShippedList';
import { NicknameShelf, type RoomNicknames } from './world/RoomNicknames';
import { handleRoomSearch } from './handlers/roomSearchHandlers';
import { handleRouteReads } from './handlers/routeReadHandlers';
import { handleRouteBoxes } from './handlers/routeBoxHandlers';
import { handleLoopPreview } from './handlers/loopPreviewHandlers';
import { handleWalked } from './handlers/walkedHandlers';
import {
  asRoomNicknames,
  refusedEntryName,
  roomNameFaultText,
  type RoomNickname
} from '../shared/roomNicknames';
import { migrateHome } from './config/Migration';
import { CHARACTER_RECORDS, homeAt, homeRoot, type Home } from './app/home';
import { WorldGraph, type Traveller } from './world/WorldGraph';
import { wearerOf } from './world/wearer';
import { rarityBook } from './world/itemRarity';
import { ratedFinds } from './world/findRarity';
import { RealmLibrary } from './world/RealmLibrary';
import { REALM_EXTENSIONS } from './world/RealmSource';
import { WorldMemory } from './world/WorldMemory';
import { FindBook } from './world/FindBook';
import { ShopBook } from './world/ShopBook';
import { DescriptionBook } from './world/DescriptionBook';
import type { RealmDescriptions } from '../shared/descriptions';
import { BossBook } from './world/BossBook';
import { FloorBook } from './world/FloorBook';
import type { RealmFloor } from '../shared/floor';
import { itemSightings } from './world/itemSightings';
import type { RealmFinds } from '../shared/finds';
import type { GearHabits } from '../shared/gearSwaps';
import type { RealmShops } from '../shared/shops';
import { asTaskId } from '../shared/tasks';
import { WorldBook } from './world/WorldBook';
import { SplitMemory } from './world/SplitMemory';
import type { RealmMemory } from '../shared/memory';
import { GearHabitBook } from './world/GearHabitBook';
import { keptPerPlayed, type KeptKind } from './world/keptPerPlayed';
import { RealmLore, realmKey } from './world/RealmLore';
import { PlayerBook } from './world/PlayerBook';
import { UnreadTally } from './session/UnreadTally';
import { cureGates } from '../shared/spellcraft';
import { spellOptionOf } from '../shared/spellOption';
import { DestinationBook, type RealmDestinations } from './world/DestinationBook';
import { LoopHistory } from './session/LoopHistory';
import { LearnedLoginFile } from './session/LearnedLoginFile';
import { bareName, WEAPON_WORN, wornOfWord } from '../shared/items';
import { invokeChoices } from '../shared/invoke';
import { handleGearSets } from './handlers/gearSetHandlers';
import { NO_LOOKUP, nameAnswersTo, shopsNamedIn, unrouted } from '../shared/world';
import { asCardCommand, withAskQuests } from '../shared/asking';
import { asPlaceKind } from '../shared/places';
import { asQuestMarks } from '../shared/quests';
import { rowPeaceFor, type RowPeace } from '../shared/mobRules';
import type { ItemRarity } from '../shared/rarity';
import type { WornBeside } from '../shared/wornBeside';
import type { EquipBlock } from '../shared/gear';
import {
  dropAllPlan,
  equipAllPlan,
  equipOnePlan,
  GEAR_ACTIONS,
  equipBlock,
  isWearable,
  NO_GEAR_PLAN,
  unequip,
  type GearAction,
  type GearPlan,
  type Wearer,
  UNKNOWN_WEARER
} from '../shared/gear';
import { planNotices } from './automation/gearNotices';
import { restoreKit } from './automation/restoreKit';
import { Belongings, peekRealm, peekSpellbook } from './session/Belongings';
import { keptFacts } from './session/KeptFacts';
import { OpenRecords } from './session/OpenRecords';
import type { CharacterRecord } from '../shared/belongings';
import { asLowLivesAnswer } from '../shared/lives';
import { NO_LORE, type RealmLoreView } from '../shared/lore';
import {
  SpellMessageBook,
  spellLoreOf,
  withRealmSpellNames,
  type SpellLore,
  type SpellMessageRow
} from '../shared/spell-messages';
import { DESC_MESSAGE_ABILITY } from '../shared/abilities';
import { loadSpellMessages } from './world/SpellMessages';
import { loadShippedSentences } from './world/ShippedSentences';
import type { ShippedSentences } from '../shared/sentences';
import { NO_REALM_PLAYERS, type RealmPlayers } from '../shared/players';
import { alsoTold, NO_FIGHTS, type FightSink } from '../shared/fights';
import { writeBugReport } from './session/BugReport';
import { FightLog } from './session/FightLog';
import { HarmLog } from './session/HarmLog';
import { NO_HARM, type HarmSink } from '../shared/harm';
import { segmentBackscrolls } from './session/backscrollMigration';
import { segmentFightLogs } from './session/fightLogMigration';
import { fightsPerSegment } from './session/fightSegments';
import { worldLeg } from './session/navigation';
import { NO_TALK, TalkLog, type TalkSink } from './session/TalkLog';
import { NO_TALK_PAGE, type TalkPage } from '../shared/talkLog';
import { handleHunting, type HuntChannels } from './handlers/huntHandlers';
import { SimulatorPool } from './app/simulatorPool';
import { ART_BUILD_SECRET } from './art/buildSecret';
import { pngOfDataUrl } from './art/pngOfDataUrl';
import { handlePortraitFiles } from './art/portraitFiles';
import { wireArt, type Art } from './art/wiring';
import { wirePeers, type Peers } from './peers/wiring';
import { screenLine } from './peers/screenLine';
import { recordingTransport } from './host/recordingTransport';
import { relayTransport, type HandlerTable } from './peers/relayTransport';
import { handleControlChannels } from './peers/controlChannels';
import { DEFAULT_ART, type ArtConfig } from '../shared/artConfig';
import { NO_PORTRAIT } from '../shared/portrait';
import { NO_SHARES } from '../shared/peers';
import { DEFAULT_PEERS } from '../shared/peersConfig';
import { NO_ROOM_ART } from '../shared/roomArt';
import { SlicedSimulator } from './session/slicedSimulator';
import { LogSweep } from './session/LogSweep';
import type { MobLoreEntry } from '../shared/lore';
import type { LoopsThrough, MovementStart, WalkStart } from '../shared/movement';
import { areaLimits, type AreaSearchPreview } from '../shared/areaSearch';
import { asCashRunAsk, type CashRunToken } from '../shared/cashRun';
import type { FightSummary } from '../shared/fights';
import { pageMapsOf, pieceNotes, pieceOf, type LairLevel } from './world/localMap';
import { killsFrom, mobResolver } from './session/mapKills';
import { arrivalSources } from './session/arrivalSources';
import { lapLegOffThread, routeOffThread } from './session/routeOffThread';
import { BossRecords } from './session/BossRecords';
import { BossWatch } from './session/BossWatch';
import { MapPlacements } from './world/MapPlacements';
import { WalkPaging } from './session/walkPaging';
import { GameMaps } from './world/GameMaps';
import { loadThemePack, type ThemePack } from './world/themePack';
import { asGameMapAsk, EMPTY_GAME_MAP } from '../shared/gameMap';
import { themePackFile, type ShippedWorld } from '../shared/worlds';
import { asHudThreshold, HUD_THRESHOLDS } from '../shared/gameViewConfig';
import { roomBrief } from './world/roomBrief';
import { slotGear, weighingOf } from './world/slotGear';
import { weaponSwings } from '../shared/weaponSwings';
import { asGearPicks } from '../shared/gearTrip';
import { NOT_KEPT } from '../shared/hunting';
import { playPlaced } from './session/Play';
import { SessionLaps } from './session/sessionLaps';
import { SaneDefaultsWatch } from './session/SaneDefaultsWatch';
import { handleSaneDefaults } from './session/saneDefaultsChannels';
import { SessionHost, type SessionSlot } from './session/SessionHost';
import { attachSnapshot, onScreen } from './session/attach';
import { WindowRegistry } from './windows/WindowRegistry';
import { ClosedTabs } from './windows/ClosedTabs';
import { Workspace } from './windows/Workspace';
import { quitGuard, type QuitAnswer } from './app/quit';
import { Recorders } from './app/Recorders';
import { putOffMarking } from './app/markingDelay';
import { t } from './app/i18n';
import { listHome } from './app/browse';
import { handleCharacterTransfer } from './handlers/transfer';
import { handleMegamud } from './handlers/megamud';
import { handleSsh } from './handlers/ssh';
import { handleLayoutFiles } from './handlers/layoutFiles';
import { handleSelling } from './handlers/sellHandlers';
import { handleCardWrites } from './handlers/cardWrites';
import { handleQuestSteps } from './handlers/questHandlers';
import { startUpdates, turnedAway, type Updates } from './update/updates';
import { startControlApi, type ControlApi } from './api/ControlApi';
import { handleFinds } from './handlers/findHandlers';
import { handleFeeds } from './handlers/feedHandlers';
import { claimHome, type HomeLock } from './app/homeLock';
import type { Caller, Host } from './host/Host';
import {
  Invoke,
  NO_BACKSCROLL,
  Push,
  Send,
  type AttachSnapshot,
  type BackscrollPage,
  type DebugSave,
  type HomeListing,
  type Notice,
  type ProfileSummary,
  type Revealed,
  type SessionId
} from '../shared/ipc';
import {
  asAutomationSwitch,
  DEFAULT_CONFIG,
  isHeldSwitch,
  type AppConfig,
  type AutomationSwitch,
  type ConfigSnapshot
} from '../shared/config';
import { hidingApiPassword } from '../shared/apiConfig';
import { asSupplyItems, normalizeStash } from '../shared/packConfig';
import { withSupply } from '../shared/supplies';
import { DEFAULT_INTERNAL } from '../shared/internal';
import { isRemoteName, REMOTE_NAMES, type RemoteGrant, type RemoteName } from '../shared/remotes';
import { asPeerGrant } from '../shared/peerGrant';
import { DEFAULT_RECONNECT_TRIES, UNSTATED_REALM_WORDS, type Profile } from '../shared/profiles';
import type { SessionSummary } from '../shared/ipc';
import type { RealmWorld } from '../shared/realm';
import { EMPTY_CHARACTER } from '../shared/character';
import { IDLE_WALK } from '../shared/walk';
import {
  isLoopScope,
  mergeLoops,
  MEGAMUD_FILE_LIMIT,
  MEGAMUD_FILES_MAX,
  type MegamudPath
} from '../shared/loops';
import { EMPTY_AUTOMATION } from '../shared/automation';
import type { ExtensionInfo, ExtensionManifest } from '../shared/extensions';
import { extensionOn } from '../shared/extensionSwitches';
import { readExtensionSwitches } from './config/extensionSwitches';
import { loadExtensions, pageFile, type LoadedExtension } from './extensions/ExtensionLoader';
import { prowessSheetOf } from '../shared/verdict';
import { asMapAsk, NO_PIECE } from '../shared/mapPiece';
import {
  asRoomIds,
  asWantedItem,
  COLLECT_ITEMS_MAX,
  EMPTY_LOOP_DRAFT,
  roomId,
  type MobPlaces,
  type RoomId,
  type Route,
  type ShopPlace
} from '../shared/world';
import { asPressedRoute } from '../shared/randomLanding';
import { HuntPlanBook } from './world/HuntPlanBook';
import { LapPlanner, planningReach, readPlanner } from './world/LapPlanner';
import { LoopDraftCache } from './world/loopDraft';
import { loopPath, readImportedLoop } from './world/loopFileImport';
import { pagesOf, type RoutePage, type RoutePages, type WalkPages } from '../shared/routeLegs';
import { errorMessage } from '../shared/values';
import { BUILD, versionWithCommit } from '../shared/build';
import { fileSlug } from '../shared/files';
import { accountOf, configuredSecrets } from '../shared/secrets';
/*
 * The one field, by name. A default import would inline the whole manifest into
 * the main chunk — the maintainer's email address and every dependency's name
 * along with it — for one string. Vite turns a JSON module into named exports,
 * so this tree-shakes to the version and nothing else. Same instinct as the
 * comment stripping in `electron.vite.config.ts`: what ships is what somebody
 * is handed.
 */
import { version as APP_VERSION } from '../../package.json';
import {
  asConnectionTarget,
  asLostEnter,
  asTerminalSize,
  realmAddress,
  realmName,
  realmNamedAt,
  realmOf,
  TERMINAL_ACTIONS,
  type ConnectionTarget,
  type Realm,
  type TerminalActionName
} from '../shared/types';
import {
  asGlobalDraft,
  asLoop,
  asProfileDraft,
  asProfileId,
  readProfileId,
  type ProfileIdFault,
  type ProfileDraft,
  asServerDraft,
  LOOP_LIMITS
} from '../shared/drafts';

/**
 * What is hosting this client. Assigned first thing in `startClient`, before
 * anything below can run: every function in this module is reached from a
 * handler, a store callback or a timer, and none of those exists until the
 * host has been handed over.
 */
let platform: Host;
/** Every handler by channel, for a call a controller relays (`RelayDesk`). */
let handlers: HandlerTable;

/**
 * Where everything the client owns lives. Decided once, before anything reads.
 *
 * Not lazily and not per record: five different places used to join a path onto
 * `path.dirname(the options file)`, and a record written to the wrong directory
 * is not an error — it is a file nobody ever reads again. See `app/home.ts`.
 * Set beside `platform`, from the host's answer for the platform's own place.
 */
let asked: ReturnType<typeof homeRoot>;
let home: Home;
/**
 * The home, held for the life of the process. Taken before anything reads a
 * file and released last; see `app/homeLock.ts` for why a host's own
 * instance lock is not enough.
 */
let homeLock: HomeLock | null = null;

let config: ConfigStore | null = null;
/** The client's own settings, beside the options file. See `shared/internal.ts`. */
let internal: InternalStore | null = null;
let profiles: ProfileStore | null = null;
/** What a file states and the client does not load, said once per change (todo 74, 134, 153). */
const refusedEntries = new RefusedEntries();
/** The servers on disk: `servers/<id>/server.yaml`. See `ServerStore`. */
let servers: ServerStore | null = null;
/** The loops on disk, at all three scopes. See `LoopStore`. */
let loops: LoopStore | null = null;
/**
 * Every realm the client has been asked for.
 *
 * One graph per realm *file*, shared by every character that names it — 55,806
 * rooms indexed twice is a cost nobody asked for, and two characters on one
 * realm is the ordinary case.
 */
let realms: RealmLibrary | null = null;
let worldBook: WorldBook | null = null;
/**
 * Monster health learned by fighting, for every realm played.
 *
 * One store rather than one per character: it is keyed by realm, and two
 * characters on one realm should share what either of them learns. The file is
 * resolved from the options file's own directory so `MUDENGINE_CONFIG`
 * relocates it with everything else.
 */
let lore: RealmLore | null = null;
/** The shipped spell message table, read once on first use. See `spellLoreFor`. */
let spellMessages: SpellMessageRow[] | null = null;
/** That table under each realm's own spell names too (todo 824), built once per realm. */
const realmSpellMessages = new WeakMap<WorldGraph, SpellMessageBook>();
/** The same table for a session with no realm. */
let plainSpellMessages: SpellMessageBook | null = null;
/** The shipped emote and death-sentence tables, read once on first use. See `sentences`. */
let shippedSentences: ShippedSentences | null = null;
/**
 * What is known about the other players on every realm dialled.
 *
 * One store, keyed by the address a character dials, so every character on a
 * realm shares what any of them sees — Soul's kit is Soul's whichever
 * character looked — and none inherits another realm's people. See `PlayerBook`.
 */
let playerBook: PlayerBook | null = null;
/**
 * Where each character on this machine has walked, one list per character,
 * filed inside it by the realm *file* rather than the address dialled: a
 * destination is a room **id**, and an id only means a place within the realm
 * data that defines it. See `DestinationBook`.
 */
let destinations: DestinationBook | null = null;
/** Which window shows which characters. See `Workspace`. */
let workspace: Workspace | null = null;

/**
 * Windows are views; sessions are the app's. Neither owns the other, which is
 * what makes closing a window safe and popping a tab out possible.
 */
const windows = new WindowRegistry();
let host: SessionHost | null = null;
/* The Map card's placements per realm world, so a step inside one places nothing again. */
const mapPlacements = new MapPlacements();
/* The walk's pages the Map card has not been sent yet, per session. */
const walkPaging = new WalkPaging();
/** The extensions found in the home at startup (todo 84). */
let extensions: readonly LoadedExtension[] = [];
/** Installed and switched off in the options file, so never loaded (todo 118). */
let extensionsOff: readonly ExtensionManifest[] = [];
/** Main's flight recorder and each window's, stopped at teardown; what stalled is kept in `stalls/` under the log directory. */
const recorders = new Recorders(() => path.join(logDirectory(), 'stalls'));
/** Deletes session logs past `logging.keepDays` (todo 04). */
let logSweep: LogSweep | null = null;
/** The worker threads every session's fight trials run on (`SimulatorPool`). */
let simulators: SimulatorPool | null = null;
/** The route worker the lap index plans its legs on. See `LapPlanner`. */
let lapPlanner: LapPlanner | null = null;
/** A second route worker, for the route panel's long reads: one never waits behind a lap index. */
let routeReader: LapPlanner | null = null;
const planOffThread = routeOffThread(worldFor, () => ({ reader: routeReader, realms }));
/** The hunting planner's channels: its worker threads and a planner for each character. */
let hunting: HuntChannels | null = null;
let updates: Updates | null = null;
let controlApi: ControlApi | null = null;
/** Where the simulator's and the hunting planner's workers were built, as the entry states them (`index.ts`). */
let simulatorWorker = '';
let huntWorker = '';
/** Where the art server's proof of work was built, the same way. */
let artWorker = '';
/** Every character's portrait and room picture from the art server (todo 20261019-0931-01, 20261020-2015-01). */
let art: Art | null = null;
/** The characters shared through the gateway, both ways (todo 20261031-1156-01). */
let peers: Peers | null = null;

/**
 * The realm knowledge base, loaded once.
 *
 * 55,806 rooms from a 655 KB gzipped file; the parse is well under a second and
 * happens before the window is shown. Querying it per line, which is what the
 * CoffeeScript engine did against SQLite, is the thing this exists to avoid.
 */
/**
 * Monster health learned by fighting.
 *
 * Beside the options file, so `MUDENGINE_CONFIG` relocates it along with the
 * characters and the realm cache — and so a smoke run cannot write into the
 * developer's own. Created after the config is resolved for exactly that
 * reason: the directory is not known until then.
 */
function createLore(): RealmLore {
  return new RealmLore({
    file: home.state('mob-lore.json'),
    notify: (message, session) => announce('lore', message, 'warn', session)
  });
}

/** One file per character (`CHARACTER_RECORDS.destinations`), for the reasons `createLore` gives. */
function createDestinations(): DestinationBook {
  return new DestinationBook({
    fileFor: (character) => home.record('destinations', character),
    notify: (message) => announce('world', message)
  });
}

/** Beside the lore, for the same reasons `createLore` gives. */
function createPlayerBook(): PlayerBook {
  return new PlayerBook({
    file: home.state('players.json'),
    notify: (message) => announce('players', message),
    forgetAfterDays: () => config?.config.logging.playerDays ?? DEFAULT_CONFIG.logging.playerDays
  });
}

/** Which world each address has said it runs. Beside the lore, like the rest. */
function createWorldBook(): WorldBook {
  return new WorldBook({
    file: home.state('worlds.json'),
    notify: (message) => announce('world', message)
  });
}

function createRealms(): RealmLibrary {
  return new RealmLibrary({
    shippedDir: shippedWorldsDir(),
    /*
     * So a realm can name a database **beside the client's own files**,
     * relatively. No shipped realm does today -- the six that ship are Paradigm
     * and the built-in world is Paradigm's own database -- but `GMUD (5X)` did
     * until 2026-09-05, and the rule it established stands: an absolute path in
     * a shipped file exists on the one computer that wrote it, so the answer
     * for a database carried alongside the client is a relative path and
     * `RealmLibrary.resolve` is the one place that knows what it resolves
     * against.
     */
    resourcesDir: resourcesDir(),
    // Beside the options file, so `MUDENGINE_CONFIG` relocates it too and the
    // smoke test needs no second variable to forget.
    cacheDir: home.state('realms'),
    // Converting a realm takes a couple of seconds and happens while somebody
    // is watching a blank terminal wondering whether it worked.
    notify: (message) => announce('world', message, 'log')
  });
}

/**
 * The realm a character plays against.
 *
 * The **server's** database, not the character's: two characters on one realm
 * walk one map, so it is stated once beside the host and the menu script. See
 * `Server.database`. A realm stating none walks whichever bundled world it
 * named at its menu on an earlier connection (`WorldBook`), and the default
 * one, announced, until it has.
 *
 * An open character keeps the world its session was built on, so an edited
 * realm, or one that says at its menu it runs the other bundled world, takes
 * effect when the tab is reopened. Asked afresh each time, the menu's word
 * loaded the second world mid-play (about 230 ms with every socket waiting)
 * and the cards read one world while the session walked the other (2026-12-29).
 */
function worldFor(id: SessionId): WorldGraph | undefined {
  return host?.worldFor(id);
}

/** What the library is asked for a session's world: the server's database and the realm's own word. */
function realmAskedFor(id: SessionId): [string, ShippedWorld | null] {
  const profile = profileFor(id);
  const learned = profile ? (worldBook?.at(realmName(realmAt(id, profile.target))) ?? null) : null;
  return [profile?.database ?? '', learned];
}

/**
 * What is known about the monsters this character will meet, and its attack spells.
 *
 * Keyed on the realm rather than on the character: how much health a giant rat
 * has is a fact about the world, so four characters on one realm share what any
 * of them learns and none of them inherits another realm's monsters. See
 * `RealmLore`.
 */
function loreFor(id: SessionId): RealmLoreView {
  const world = worldFor(id);
  // Before the store exists there is nothing to learn from and nowhere to
  // learn to, which is the honest answer rather than a reason to throw.
  return lore?.forRealm(world?.info.source ?? 'none', world, () => playedBy(id), id) ?? NO_LORE;
}

/**
 * The sentences a spell prints when it lands and when it ends.
 *
 * The shipped half is one file for every realm (`resources/world/
 * spell-messages.csv`, the server's message data by spell name); the learned
 * half is kept by `RealmLore` beside the monster health, keyed on the realm
 * for the same reason — a sentence the server prints for a spell is a fact
 * about the world. Before the store exists the shipped table is still read,
 * and what is learned then goes nowhere, which is the honest answer.
 */
function spellLoreFor(id: SessionId): SpellLore {
  const world = worldFor(id);
  const shipped = shippedSpellMessages(world);
  return (
    lore?.spellsFor(world?.info.source ?? 'none', shipped, id) ??
    spellLoreOf(shipped, new SpellMessageBook())
  );
}

/** The shipped table, with the realm's renamed spells joined by message record. */
function shippedSpellMessages(world: WorldGraph | undefined): SpellMessageBook {
  const rows = (spellMessages ??= loadSpellMessages(
    path.join(shippedWorldsDir(), 'spell-messages.csv'),
    (message) => announce('world', message)
  ));
  if (world === undefined) return (plainSpellMessages ??= SpellMessageBook.fromRows(rows));
  let book = realmSpellMessages.get(world);
  if (book === undefined) {
    book = SpellMessageBook.fromRows(
      withRealmSpellNames(rows, world.spellsByMessage(DESC_MESSAGE_ABILITY))
    );
    realmSpellMessages.set(world, book);
  }
  return book;
}

/**
 * The server's own words for an emote and for a monster dying, one pair for
 * every session: neither is a fact about a realm, so neither is keyed on one.
 * Read on first use, like the spell table, and reported the same way.
 */
/**
 * Each world's game view map (todo 140), laid out on first ask. Paradigm's
 * theme pack serves every world, read once and reported like the sentences.
 */
const gameMaps = new WeakMap<WorldGraph, GameMaps>();
let themePack: ThemePack | null = null;
function gameMapsFor(world: WorldGraph): GameMaps {
  themePack ??= loadThemePack(shippedWorldsDir(), themePackFile('paradigm'), (message) =>
    announce('world', message)
  );
  let maps = gameMaps.get(world);
  if (!maps) {
    maps = new GameMaps(world, themePack);
    gameMaps.set(world, maps);
  }
  return maps;
}

function sentences(): ShippedSentences {
  shippedSentences ??= loadShippedSentences(shippedWorldsDir(), (message) =>
    announce('world', message)
  );
  return shippedSentences;
}

/**
 * Where this character has walked on its realm.
 *
 * Its own list, filed by the realm file as `loreFor` is, because a destination
 * is a room **id** and an id only means a place within the data that defines it.
 * Before the store exists there is nowhere to write and nothing to read, and a
 * pair of no-ops is the honest answer rather than a reason to throw.
 */
function destinationsFor(id: SessionId): RealmDestinations {
  const world = worldFor(id);
  return (
    destinations?.forCharacter(id, world?.info.source ?? 'none') ?? {
      remember: () => {},
      latest: () => []
    }
  );
}

/**
 * What is known about the other players in one realm.
 *
 * Keyed on the **realm played** (`realmName`), not on the world file the lore
 * uses: Soul on GreaterMUD is not Soul on a MajorMUD board that ships the same
 * map data, and Paradigm's PvE and PvP sit behind one address (todo 34). The
 * host asks with the realm each connection actually plays.
 */
function playersAt(realm: Realm): RealmPlayers {
  return playerBook?.forRealm(realmName(realm)) ?? NO_REALM_PLAYERS;
}

/**
 * The lines the parser did not read in one realm, for the debug window
 * (todo 73). Keyed on the realm played (`realmName`), like `playersAt`; held
 * for the life of the process and never written down.
 */
const unreadBooks = new Map<string, UnreadTally>();
function unreadFor(realm: string): UnreadTally {
  let tally = unreadBooks.get(realm);
  if (tally === undefined) {
    tally = new UnreadTally();
    unreadBooks.set(realm, tally);
  }
  return tally;
}

/** The same, for where a character's own file says it plays — what a session starts seeded from. */
function playersFor(id: SessionId): RealmPlayers {
  const target = profileFor(id)?.target;
  return target ? playersAt(realmAt(id, target)) : NO_REALM_PLAYERS;
}

/**
 * Which realm a dial at `target` is before its menu says (todo 34): the one
 * this character's record was last kept for at that address, else the address
 * alone. The open record's first, since the file lags it by a deferred write.
 */
function realmAt(id: SessionId, target: ConnectionTarget): Realm {
  const kept = belongings.get(id)?.realm ?? peekRealm(home.record('belongings', id));
  return (kept === null ? null : realmNamedAt(kept, target)) ?? realmOf(target);
}

/**
 * Where what a character has learned about its realm is kept.
 *
 * One file per character, beside the options file and the profiles — which is
 * what makes `MUDENGINE_CONFIG` relocate it with everything else, and what keeps
 * a test run from writing into somebody's real record.
 *
 * Kept open for the life of the session, closed with its tab or on quit, so the deferred
 * write has somewhere to land. Built lazily rather than per call: a store
 * constructed on every block would re-read the file on every block.
 */
const memories = new OpenRecords<WorldMemory>('memory');
/**
 * The realm-wide half of each character's memory, one store per realm.
 *
 * What a shop turns out to stock is a fact about the *world*, not about
 * whichever character walked in and typed `list` — the same reasoning that puts
 * learned monster health in `RealmLore` and other players in `PlayerBook`. Kept
 * per character it was re-learned by every character in turn, each spending the
 * command that teaches it. Keyed on the realm file, like the lore, because the
 * room numbers only mean the same places within one map.
 */
const realmMemories = new Map<string, WorldMemory>();

/** The shared half for a realm, created on first use. See `realmMemories`. */
function realmMemoryFor(realm: string): WorldMemory {
  const existing = realmMemories.get(realmKey(realm));
  if (existing) return existing;
  const store = new WorldMemory(
    home.state('memory', `realm-${realmKey(realm)}.json`),
    realm,
    (message) => announce('memory', message),
    (message) => announce('memory', message)
  );
  realmMemories.set(realmKey(realm), store);
  return store;
}

/**
 * The realm `id` plays now, as `realmName` writes it: the open record's, which
 * the host re-keys when the menu is answered, else the last known one. Asked
 * at each read rather than once, since the menu can change it mid-connection
 * (todo 34).
 */
function playedBy(id: SessionId): string {
  const open = belongings.get(id)?.realm;
  if (open !== undefined) return open;
  const target = profileFor(id)?.target;
  return target ? realmName(realmAt(id, target)) : 'none';
}

/**
 * One find log per realm played on one world file (`playedKey`), created on
 * first use. A room number only means a place within one map, and a find in
 * Paradigm's PvE is not in its PvP (todo 34).
 */
const realmFinds = new Map<string, FindBook>();

function findsFor(id: SessionId): RealmFinds | undefined {
  // Nothing to be wrong about and nothing to write against: see `memoryFor`.
  const book = realmStoreFor(id, realmFinds, FindBook, 'finds');
  if (book === undefined) return undefined;
  return {
    search: (room, found) => book().search(room, found),
    forget: (key) => book().forget(key),
    get all() {
      return ratedFinds(book().all, worldFor(id));
    }
  };
}

/** One shop record per realm played on one world file, kept as `realmFinds` is. */
const realmShops = new Map<string, ShopBook>();

function shopsFor(id: SessionId): RealmShops | undefined {
  const book = realmStoreFor(id, realmShops, ShopBook, 'shops');
  if (book === undefined) return undefined;
  return {
    stock: (shelf) => book().stock(shelf),
    get all() {
      return book().all;
    }
  };
}

/** What each player was seen wearing to rest and to fight, kept as `realmShops` is. */
const realmGearHabits = new Map<string, GearHabitBook>();

function gearHabitsFor(id: SessionId): GearHabits | undefined {
  const book = realmStoreFor(id, realmGearHabits, GearHabitBook, 'gear');
  if (book === undefined) return undefined;
  return {
    purpose: (player, worn) => book().purpose(player, worn),
    saw: (player, worn, purpose, at) => book().saw(player, worn, purpose, at)
  };
}

/** The room descriptions read in each realm played on one world (todo 140), kept as `realmShops` is. */
const realmDescriptions = new Map<string, DescriptionBook>();

function descriptionsFor(id: SessionId): RealmDescriptions | undefined {
  const book = realmStoreFor(id, realmDescriptions, DescriptionBook, 'descriptions');
  if (book === undefined) return undefined;
  return { saw: (room, at) => book().saw(room, at) };
}

/** The items seen lying in each realm played on one world, kept as `realmShops` is. */
const realmFloors = new Map<string, FloorBook>();

function floorFor(id: SessionId): RealmFloor | undefined {
  const book = realmStoreFor(id, realmFloors, FloorBook, 'floor');
  if (book === undefined) return undefined;
  return {
    saw: (room, at) => book().saw(room, at),
    get all() {
      return book().all;
    }
  };
}

/** When each realm's bosses were seen and killed, kept as `realmShops` is. */
const realmBossBooks = new Map<string, BossBook>();

/** The hunting planner's saved characters in each realm played on one world, kept as `realmShops` is. */
const realmHuntPlans = new Map<string, HuntPlanBook>();

/**
 * The store of one kind for the realm a session plays, opened on first ask
 * and read through the realm at each, so a menu's choice moves it. Undefined
 * while the session has no world.
 */
function realmStoreFor<T>(
  id: SessionId,
  open: Map<string, T>,
  Store: new (file: string, stamp: string, onError: (message: string) => void) => T,
  kind: KeptKind
): (() => T) | undefined {
  const world = worldFor(id)?.info.source;
  if (world === undefined) return undefined;
  return () =>
    keptPerPlayed(
      open,
      kind,
      { world, played: playedBy(id), fileFor: (name) => home.state('memory', name) },
      (file, stamp) => new Store(file, stamp, (message) => announce('memory', message))
    );
}

function memoryFor(id: SessionId): WorldMemory | undefined {
  const world = worldFor(id);
  /*
   * Keyed by realm, because an edge learned on the shipped realm says nothing
   * about a private one — the room numbers do not even mean the same places.
   * With no realm data at all there is nothing to be wrong about and nothing
   * to learn against, so nothing is kept. A tab reopened on another world
   * closes the record for the one it had.
   */
  const realm = world?.info.source;
  if (realm === undefined) return undefined;

  const say = (message: string): void => announce('memory', message, 'warn', id);
  const file = home.record('memory', id);
  return memories.at(id, realm, () => new WorldMemory(file, realm, say, say));
}

/**
 * What a session learns about its realm — its own exits, and the realm's shops.
 *
 * See `SplitMemory`: an exit is this character's exploration and a shop's stock
 * is the world's, so the two halves are kept in two files and routed by reason.
 */
function splitMemoryFor(id: SessionId): RealmMemory | undefined {
  const own = memoryFor(id);
  if (!own) return undefined;
  const realm = worldFor(id)?.info.source;
  // `memoryFor` already returned undefined without a realm, so this is only
  // reachable with one; checked rather than asserted because the two reads are
  // separate calls and an unchecked `!` here would be a claim about that.
  if (realm === undefined) return own;
  return new SplitMemory(own, realmMemoryFor(realm));
}

/**
 * Where a character's fights are written down.
 *
 * Beside the options file like the memory and the lore, so `MUDENGINE_CONFIG`
 * relocates every record together and a test run cannot write into somebody's
 * real one. Kept open for the life of the session and flushed on quit, because
 * the write is deferred and quitting is exactly when a deferred write has not
 * happened yet.
 *
 * Off when `logging.fights` is off, and then it writes nothing rather than
 * writing an empty file: a setting that leaves a file behind has not been
 * turned off.
 */
const fightLogs = new Map<SessionId, FightLog>();
/** Each session's planned laps (`loop:through`, the hunting planner's loops), dropped with it. */
const laps = new SessionLaps({
  planner: () => lapPlanner,
  session: (id) => host?.get(id)?.manager,
  world: (id) => worldFor(id),
  fileOf: (world) => realms?.fileOf(world) ?? null,
  shipped: () => loopCatalogue().all()
});
/** Each loaded character's bosses, warned about as their regen time nears its end. */
const bossWatch = new BossWatch({
  sessions: () => host?.ids ?? [],
  world: (id) => worldFor(id),
  kills: (id, world) => killsFrom(fightLogs.get(id), world),
  publish: (id, warning) => windows.toAll(Push.bossDue, { session: id, payload: warning }),
  record: (id, text) => recordAction(id, 'boss', text),
  fault: (id, message) => announce('boss clock', message, 'warn', id)
});
/** What every character sees and kills of its realm's bosses, for the Bosses card. */
const bossRecords = new BossRecords({
  world: (id) => worldFor(id),
  book: (id) => realmStoreFor(id, realmBossBooks, BossBook, 'bosses')?.(),
  kills: (id, world) => killsFrom(fightLogs.get(id), world),
  publish: (id, bosses) => windows.toAll(Push.bosses, { session: id, payload: bosses }),
  record: (id, text) => recordAction(id, 'boss', text)
});
/**
 * The startup split of every old one-file fight log into segments (todo 13).
 * Each log waits for it before touching its record; it never rejects.
 */
let fightsSegmented: Promise<void> = Promise.resolve();
/** The same for every old one-file backscroll (todo 14); each console waits for it. */
let backscrollSegmented: Promise<void> = Promise.resolve();

function fightsFor(id: SessionId): FightSink {
  if (!(config?.config.logging.fights ?? DEFAULT_CONFIG.logging.fights)) return NO_FIGHTS;
  const existing = fightLogs.get(id);
  if (existing) return existing;
  const log = new FightLog(
    home.record('fights', id),
    { notice: (message) => announce('fights', message, 'warn', id) },
    fightsSegmented
  );
  fightLogs.set(id, log);
  // Folded now, off the thread, so the first monster card answers without the wait. `ready` never rejects.
  void log.ready();
  return log;
}

/** What each monster did to the character, beside its fight log (todo 26). */
const harmLogs = new Map<SessionId, HarmLog>();

function harmFor(id: SessionId): HarmSink {
  if (!(config?.config.logging.fights ?? DEFAULT_CONFIG.logging.fights)) return NO_HARM;
  const existing = harmLogs.get(id);
  if (existing) return existing;
  const log = new HarmLog(home.record('fights', id), {
    notice: (message) => announce('fights', message, 'warn', id),
    // Asked at a fight's opening, against the character as that line found it.
    predict: (mob, state) => host?.get(id)?.manager?.odds.predict(mob, state) ?? null
  });
  harmLogs.set(id, log);
  return log;
}

/**
 * The Talk card's history, per character, beside the fights and for the same
 * reason: what somebody said outlives the socket, and a restart that started
 * the card empty was a conversation lost.
 *
 * Off when `logging.conversations` is off, and then nothing is written and
 * nothing restored — the FightLog's rule. Retention is read at creation,
 * which is when the prune happens; a config edit reaches the next launch.
 */
const talkLogs = new Map<SessionId, TalkLog>();

function talkFor(id: SessionId): TalkSink {
  if (!(config?.config.logging.conversations ?? DEFAULT_CONFIG.logging.conversations)) {
    return NO_TALK;
  }
  const existing = talkLogs.get(id);
  if (existing) return existing;
  const log = new TalkLog(
    home.record('talk', id),
    config?.config.logging.conversationDays ?? DEFAULT_CONFIG.logging.conversationDays,
    { notice: (message) => announce('talk', message, 'warn', id) }
  );
  talkLogs.set(id, log);
  return log;
}

/**
 * A character's own record — what each bank holds, and what was in each worn
 * slot.
 *
 * Beside the memory and the fights, and keyed on **both** the character and the
 * address it dialled: what is in Rand's vault is not in Probe's, neither is the
 * kit on Rand's back, and both belong to the server — so a character dialled at
 * a saved realm from the palette must not be shown either from somewhere else.
 * That second key is why this is built at connect rather than at session
 * creation like `memoryFor`: the address is not known until then.
 *
 * A session that re-dials a *different* realm gets a different record, and the
 * one it had is closed on the way out so its deferred write lands.
 */
const belongings = new OpenRecords<Belongings>('belongings');

/** The loops each character started by name (todo 28), opened on first use. */
const loopHistories = new Map<SessionId, LoopHistory>();

function loopHistoryFor(id: SessionId): LoopHistory {
  const existing = loopHistories.get(id);
  if (existing) return existing;
  const history = new LoopHistory(home.record('recentLoops', id), (message) =>
    announce('loops', message, 'warn', id)
  );
  loopHistories.set(id, history);
  return history;
}

/** One file per character (`CHARACTER_RECORDS.login`), held for the run like the loops started. */
const learnedLogins = new Map<SessionId, LearnedLoginFile>();

function learnedLoginFor(id: SessionId): LearnedLoginFile {
  const existing = learnedLogins.get(id);
  if (existing) return existing;
  const file = new LearnedLoginFile(home.record('login', id), (message) =>
    announce('session', message, 'warn', id)
  );
  learnedLogins.set(id, file);
  return file;
}

function belongingsAt(id: SessionId, played: Realm): CharacterRecord {
  const realm = realmName(played);
  return belongings.at(
    id,
    realm,
    () =>
      new Belongings({
        file: home.record('belongings', id),
        realm,
        notify: (message) => announce('belongings', message, 'warn', id)
      })
  );
}

const keptOf = keptFacts({
  open: (id) => belongings.get(id),
  file: (id) => home.record('belongings', id),
  realmAt: (id, target) => realmName(realmAt(id, target)),
  targetOf: (id) => profileFor(id)?.target
});

/**
 * Whether the realm says an item goes in a slot, **and that this character may
 * have it**.
 *
 * The realm's own `Worn` code, read through the item table, and **not** a guess
 * from the name or from the item's kind. Without it *Equip all* would send
 * `wear healing potion` once per potion, each answered with a refusal, out of
 * the same budget. An item the realm does not carry answers no: a private
 * realm's own item is exactly where the client knows nothing, and refusing
 * costs a button where guessing costs a broadcast.
 *
 * The restriction half is the same `equipBlock` the pack's own row button
 * draws from, for the reason `shared/gear.ts` exists at all: a bulk action that
 * sent `wear` at the four items the card had just struck through would spend
 * four commands to be refused four times, and the two halves of one question
 * would disagree on screen. Unknown still refuses nothing — a character whose
 * stat sheet has not printed gets the same *Equip all* it always had.
 */
function wearableIn(session: SessionId, name: string): boolean {
  const world = worldFor(session);
  if (!world) return false;
  const key = bareName(name);
  const item = world.itemsNamed([key])[key];
  if (!isWearable(item)) return false;
  return equipBlock(item, wearerIn(session)) === null;
}

/**
 * Who this character is, in the realm's own row ids.
 *
 * Shared by the `wearer` query the pack asks and by `wearableIn` above, so the
 * card and the bulk action cannot resolve the same character two ways.
 */
function wearerIn(session: SessionId): Wearer {
  const state = host?.get(session)?.manager.character;
  return state ? wearerOf(state, worldFor(session) ?? null) : UNKNOWN_WEARER;
}

/** Where session logs go: the configured directory, or the per-user data dir. */
/**
 * How a character should be named on screen and in a file it produces.
 *
 * A top-level function rather than a closure inside the host's options because
 * a bug report has to name the character it is about, and that is asked from an
 * IPC handler rather than from the rail.
 *
 * The name the *realm* gave them wins, because that is who the player thinks
 * they are: a profile's display name is a filename until the stat sheet
 * arrives, and "Main" identifies nobody. The server comes along so that two
 * characters on two realms are told apart at a glance.
 */
function labelOf(id: SessionId): { name: string; server: string; accent: string } {
  const profile = profileFor(id);
  const learned = keptOf.nameFor(id) ?? host?.get(id)?.manager.character.name ?? null;
  const target = host?.get(id)?.manager.state.target;
  return {
    name: learned ?? profile?.name ?? id,
    server: profile?.serverName ?? target?.host ?? '',
    accent: profile?.accent ?? 'cyan'
  };
}

/**
 * Which mudengine this is.
 *
 * **Not `app.getVersion()` alone.** In a package that reads the version
 * electron-builder wrote into the app's `package.json`; in development the app
 * path is not this project's, so it answers with *Electron's* version — the
 * first report this wrote said `version 33.4.11` next to `Electron 33.4.11`,
 * which tells whoever is diagnosing it nothing at all. The repository's own
 * `package.json` is bundled at build time and is the same file electron-builder
 * takes the packaged version from, so the two cannot disagree. The commit it
 * was built from rides beside it (`src/shared/build.ts`).
 */
function appVersion(): string {
  return versionWithCommit(APP_VERSION, BUILD, t);
}

function logDirectory(): string {
  const configured = config?.config.logging.directory ?? '';
  return configured.length > 0 ? configured : home.state('logs');
}

/**
 * The bundled resources directory.
 *
 * electron-builder flattens `resources/` into the app's own resources root, so
 * the `resources/` path segment exists only in the source tree.
 *
 * In development this cannot be derived from one path: launching the built
 * main directly puts it at `<root>/out`, while `electron-vite dev` puts it at
 * `<root>`. Depending on one of those silently found no resources under the
 * other — the realm data failed to load and the annotated config template was
 * quietly replaced by an empty file. The host names its candidates and they
 * are probed here for a file that must be there.
 */
function resourcesDir(): string {
  if (platform.resourcesPath !== null) return platform.resourcesPath;

  const candidates = platform.resourceCandidates();
  const found = candidates.find((dir) => existsSync(path.join(dir, 'config', 'default.yaml')));
  if (!found) console.warn(`resources: none of ${candidates.join(', ')} look right`);
  return found ?? candidates[0]!;
}

/** Where the bundled worlds and their sentence tables are. */
function shippedWorldsDir(): string {
  return path.join(resourcesDir(), 'world');
}

/**
 * The client's own icon, as a file on disk.
 *
 * Beside the realm data in `resources/`, which electron-builder flattens into
 * the package's resources root — so one path answers for a package and for a
 * development run alike. `build/icon.png` is the *packaging* copy and is never
 * shipped inside the app; this is the one the running window uses.
 */
function appIcon(): string {
  return path.join(resourcesDir(), 'icon.png');
}

/**
 * Where an options file may be sitting from before the tree existed.
 *
 * Two places, and both of them are history: `<userData>/config.yaml` is where a
 * packaged build kept it, and `resources/config/user.yaml` is where a
 * development run did — inside the source checkout, which is how a player's
 * real characters and their real passwords came to live in a git working tree.
 * `migrateHome` moves the first of these that exists, with everything beside
 * it, and then this list never matches again.
 */
function legacyOptionsFiles(): string[] {
  return [
    path.join(home.root, 'config.yaml'),
    platform.packaged ? '' : path.join(resourcesDir(), 'config', 'user.yaml')
  ];
}

function configTemplate(): string {
  return path.join(resourcesDir(), 'config', 'default.yaml');
}

/**
 * Puts the realms the client ships into the home: on first run, and again on
 * the start after one that stopped part way (`config/shippedRealms.ts`).
 */
function seedShippedRealms(): void {
  const serversDir = home.serversDir;
  const refilling = existsSync(serversDir);
  const { written, error } = seedServers({
    shipped: path.join(resourcesDir(), 'servers'),
    serversDir
  });
  if (error !== null) {
    announce('servers', t('notices.config.servers.seedFailed', { serversDir, message: error }));
  } else if (refilling && written.length > 0) {
    announce(
      'servers',
      t('notices.config.servers.refilled', { ids: written.join(', '), serversDir })
    );
  }
}

function profileTemplate(): string {
  return path.join(resourcesDir(), 'config', 'profile.default.yaml');
}

/** The client's own settings template, copied beside the options on first run. */
function internalTemplate(): string {
  return path.join(resourcesDir(), 'config', 'internal.yaml');
}

/** MegaMUD's monster table, the lowest scope of every monster list. See `MegamudMonsters`. */
let megamudTable: MegamudMonsters | null = null;

function megamudMonsters(): MegamudMonsters {
  megamudTable ??= new MegamudMonsters(path.join(resourcesDir(), 'megamud', 'monsters.yaml'));
  return megamudTable;
}

/** Sane defaults for every character in play, over the shipped tree. See `SaneDefaultsWatch`. */
let saneDefaultsWatch: SaneDefaultsWatch | null = null;

function saneDefaults(): SaneDefaultsWatch {
  if (saneDefaultsWatch !== null) return saneDefaultsWatch;
  const tree = new SaneDefaultsFile(
    path.join(resourcesDir(), 'config', 'sane-defaults.yaml'),
    (message) => announce('defaults', message)
  );
  saneDefaultsWatch = new SaneDefaultsWatch({
    nodes: () => tree.nodes(),
    profile: (id) => {
      const profile = profileFor(id);
      return profile === undefined
        ? null
        : { awaits: profile.awaitsSaneDefaults, automation: profile.config.automation };
    },
    state: (id) => host?.get(id)?.manager.character ?? null,
    write: (id, writes, first) => {
      const result = settingsEditor().setAutomationValues(
        id,
        writes,
        first ? 'sane-defaults' : null
      );
      return result.ok ? null : result.error;
    },
    notice: (id, message) => announce('defaults', message, 'log', id),
    record: recordAction
  });
  return saneDefaultsWatch;
}

/** The shipped loops, read once. See `LoopCatalogue`. */
let catalogue: LoopCatalogue | null = null;

/*
 * Lazily, and not at startup like the realm data: the realm is announced on the
 * way up precisely so a package that cannot find it says so, and it is needed
 * to route anywhere. This is needed only by a screen somebody has to open.
 */
function loopCatalogue(): LoopCatalogue {
  catalogue ??= new LoopCatalogue(path.join(resourcesDir(), 'loops', 'megamud.yaml'));
  return catalogue;
}

/** Room names: MegaMUD's list, read once, the player's in front, fitted per world (`RoomNicknames`). */
let nicknameList: ShippedList<RoomNickname> | null = null;
let nicknames: NicknameShelf | null = null;

function shippedNicknames(): readonly RoomNickname[] {
  nicknameList ??= new ShippedList(
    path.join(resourcesDir(), 'rooms', 'megamud.yaml'),
    'rooms',
    (value) =>
      asRoomNicknames(value, (refusal) =>
        announce(
          'world',
          t('notices.world.nicknameRefused', {
            code: refusedEntryName(refusal),
            reason: roomNameFaultText(refusal.fault, t)
          })
        )
      )
  );
  return nicknameList.all();
}

function nicknamesOf(world: WorldGraph): RoomNicknames {
  nicknames ??= new NicknameShelf(
    { shipped: shippedNicknames, own: () => config?.config.rooms ?? DEFAULT_CONFIG.rooms },
    {
      fitted: (kept, shipped) =>
        kept === 0
          ? announce('world', t('notices.world.nicknamesNone', { shipped }))
          : announce('world', t('notices.world.nicknames', { kept, shipped }), 'log'),
      unfit: (codes) =>
        announce('world', t('notices.world.ownRoomsUnfit', { codes: codes.join(', ') })),
      overrides: (codes) =>
        announce('world', t('notices.world.ownRoomsOverride', { codes: codes.join(', ') }))
    }
  );
  return nicknames.of(world);
}

/** The character with this id, if a profile file defines one. */
function profileFor(id: SessionId): Profile | undefined {
  return profiles?.profiles.find((profile) => profile.id === id);
}

/**
 * The options one session runs under: its profile's overlay.
 *
 * The global file answers only for a session whose file has gone while it was
 * connected — deleting a file is an edit, and an edit must not cut a socket —
 * and that session keeps the client's defaults until it is idle and closes.
 * Nothing else runs without a profile.
 */
function configFor(id: SessionId): AppConfig {
  return profileFor(id)?.config ?? config?.config ?? DEFAULT_CONFIG;
}

/** Pushes an app-level payload to every live window. */
function push(channel: string, payload: unknown): void {
  windows.toAll(channel, payload);
}

/**
 * A character's notice goes only to the windows whose rail has its tab
 * (`Workspace.viewsWithTab`): any other window printed it in whichever tab it
 * showed. By tab rather than `toAttached`, because a notice said before the
 * console attaches is held for it there (`heldNotices`) and would otherwise be
 * lost. One about the client goes to every window.
 */
function pushNotice(payload: Notice): void {
  const about = payload.session;
  if (about === null || !workspace) {
    push(Push.notice, payload);
    return;
  }
  for (const windowId of workspace.viewsWithTab(about, windows.ids(), railOf)) {
    windows.toWindow(windowId, Push.notice, payload);
  }
}

/**
 * The character a typed line is for, when the window that sent it has that
 * character's tab (`Workspace.viewsWithTab`, as `pushNotice` asks), else null.
 * Any other window has no console or card for it, so its line is a renderer
 * mistake, refused and said rather than sent as the wrong character (todo
 * 20261102-2220-02). A session the host does not have is dropped without a
 * notice, as before.
 */
function typedFromItsTab(caller: Caller, session: SessionId): SessionSlot | null {
  const slot = host?.get(session);
  if (!slot) return null;
  if (workspace?.viewsWithTab(session, [caller.windowId], railOf).length === 1) return slot;
  // A player controlling it types from its own window there (`RelayDesk`).
  if (peers?.isRelayWindow(caller.windowId, session) === true) return slot;
  refuseTyped(caller, t('app.input.notThisWindow', { name: nameOfCharacter(session) }));
  return null;
}

/** A typed payload as the line it must be, or null, refused out loud. */
function typedText(caller: Caller, session: SessionId, data: unknown): string | null {
  if (typeof data === 'string') return data;
  refuseTyped(caller, t('app.input.notText', { name: nameOfCharacter(session) }));
  return null;
}

/** The tab's name for a character, or its id once its file has gone. */
function nameOfCharacter(session: SessionId): string {
  return profileFor(session)?.name ?? session;
}

function refuseTyped(caller: Caller, message: string): void {
  const payload: Notice = { session: null, message };
  caller.send(Push.notice, payload);
  console.warn(`input: ${message}`);
}

/** An engine message. A null session means it is about the client, not a character. */
function notice(message: string, session: SessionId | null = null): void {
  const payload: Notice = { session, message };
  pushNotice(payload);
  /*
   * And to stdout.
   *
   * A notice is the client explaining itself — an options file that will not
   * parse, a character that cannot load, a realm that had to be fallen back
   * from. It reaches the terminal, which xterm draws to a *canvas*: not in the
   * DOM, not in a log file, and gone the moment the window is closed. When
   * somebody asks why the client did something, this is the record, and a
   * packaged app's stdout is where it can actually be read from.
   */
  console.log(session === null ? `notice: ${message}` : `notice[${session}]: ${message}`);
}

/**
 * A subsystem explaining itself, in both places at once: the terminal gets the
 * notice, and stdout gets the same line with who is speaking in front — the
 * record that survives the window closing. One helper because the nine stores
 * that report this way had each restated the pair inline.
 */
function announce(
  prefix: string,
  message: string,
  level: 'log' | 'warn' = 'warn',
  session: SessionId | null = null
): void {
  /*
   * The push, then the record — the same two places `notice` writes to, and
   * deliberately not by calling it. It did, and so every line a store reported
   * appeared on stdout **twice**: once as `world: Converting the realm
   * database…` and again as `notice: Converting the realm database…`. The
   * subsystem prefix is what this helper exists to add, so it is the one that
   * stays; `notice` keeps its own for the callers that speak for the client
   * rather than for a store.
   */
  const payload: Notice = { session, message };
  pushNotice(payload);
  console[level](session === null ? `${prefix}: ${message}` : `${prefix}[${session}]: ${message}`);
}

function createConfig(): ConfigStore {
  /*
   * Bring the file up to the template before anything reads it.
   *
   * The client used to *report* the gap instead, on every reload, and the
   * report was the thing people actually saw: a file that had correctly
   * dropped `servers:` when realms became directories was told it was out of
   * date every few seconds, for ever. Filling the gap leaves nothing to say —
   * see `reconcileWithTemplate`, which only ever adds a block that is absent.
   */
  const brought = reconcileWithTemplate(home.options, configTemplate());
  // Said once, when something actually changed. This is the only code besides
  // `migrateHome` that edits a file somebody else wrote, and a client that
  // rewrites your options silently is one you cannot trust with them.
  if (brought.added.length > 0) {
    notice(t('app.config.templateAdded', { added: brought.added.join(', ') }));
  }
  if (brought.error !== null) {
    notice(t('app.config.templateReconcileFailed', { error: brought.error }));
  }

  const store = new ConfigStore({
    /*
     * One place, always. There is no search any more: `home` decided where the
     * tree is before anything read from it, and `migrateHome` has already
     * brought an older layout across, so a file that is not there is a first
     * run rather than a file somewhere else.
     */
    override: home.options,
    searchPaths: [home.options],
    template: configTemplate()
  });

  store.on('change', (snapshot) => {
    push(Push.config, forWindow(snapshot));
    /*
     * Profiles are overlays on this file, so a reload has to be reapplied to
     * every character before anything reads it back. `refresh` re-resolves them
     * against the new base and emits, which is what reconfigures the sessions.
     */
    if (profiles) profiles.refresh();
    else host?.reconfigure();
    controlApi?.settingsChanged();
    /*
     * Only when something went wrong.
     *
     * A parse error has to be visible or a silently ignored edit reads as a
     * broken watcher. A *successful* reload does not: the file is polled twice
     * a second and every save an editor makes is a reload, so announcing them
     * put three identical lines in the console for one Ctrl-S and pushed the
     * game off the screen. What changed is already visible in the thing that
     * changed.
     */
    if (snapshot.error) notice(t('app.config.reloadFailed', { error: snapshot.error }));
    for (const message of refusedEntries.fresh(store.source)) notice(message);
  });

  for (const message of refusedEntries.fresh(store.source)) notice(message);
  store.watch();
  return store;
}

/**
 * Brings the set of live sessions in line with the set of profile files.
 *
 * Adding a character is dropping a YAML file in; removing one is deleting it.
 * The asymmetry is deliberate: **a file disappearing never disconnects a live
 * character.** Deleting a file is an edit, and an edit must not be able to cut
 * a socket out from under someone who is standing in a dangerous room. The
 * session stays until it is idle, and says so.
 */
function syncSessions(snapshot: ProfileSnapshot): void {
  if (!host) return;

  for (const profile of snapshot.profiles) {
    if (unloaded.has(profile.id)) continue;
    host.ensure(profile.id);
  }

  /*
   * With no profiles at all there is no session. There used to be one — an
   * anonymous session driven by `connection:`, the shape the client had before
   * profiles existed — and every feature since had to carve a case out for it
   * (retired 2026-08-29; see `NO_SESSION`). Making a character is step one, so
   * the renderer opens the new-character form, and this says so once.
   *
   * Once per launch: a message repeated on every profile poll is a message
   * nobody reads. To stdout as well as the window, because with no session
   * there is no console for it to land in.
   */
  if (snapshot.profiles.length === 0 && !saidHowToAddACharacter) {
    saidHowToAddACharacter = true;
    notice(t('app.onboarding.noCharactersYet'));
  }

  const known = new Set(snapshot.profiles.map((profile) => profile.id));
  for (const id of host.ids) {
    if (known.has(id)) continue;

    const phase = host.get(id)?.manager.state.phase;
    if (phase !== undefined && !DORMANT_PHASES.has(phase)) {
      notice(t('app.profiles.fileGoneStillConnected', { id }), id);
      continue;
    }
    host.remove(id);
  }

  // Profiles are overlays, so any change to one — or to the file underneath it
  // — has to reach the running session.
  host.reconfigure();

  for (const error of snapshot.errors) notice(t('app.profiles.loadFailed', { error }));
}

/**
 * Whether the "no characters yet" line has been said this launch.
 *
 * Profiles are polled, so without this it would be said every poll — and a
 * message repeated forever is one nobody reads, including the times it matters.
 */
let saidHowToAddACharacter = false;

/** Phases in which a session is not holding a socket and can safely be dropped. */
const DORMANT_PHASES = new Set(['idle', 'closed', 'error']);

/**
 * Characters the player has closed.
 *
 * A profile file is the statement that a character *exists*; a tab is the
 * statement that they are playing it now. Without this set, closing a tab would
 * be undone by the next directory poll, which is a close button that does not
 * close. Kept across restarts (`ClosedTabs`), or every character came back at the
 * next launch.
 */
const unloaded = new ClosedTabs((message) => notice(message));

/**
 * A list of remotes off the wire, or `null` if any of it is not one.
 *
 * **Refused whole, never filtered.** Dropping the unrecognised entries and
 * writing the rest would silently write a permission somebody did not choose —
 * and the direction that is safe in an options file (drop, narrow) is the wrong
 * one for a click, where the honest answer is that the client did not
 * understand and nothing was written.
 */
function asRemoteNames(value: unknown): RemoteName[] | null {
  if (!Array.isArray(value)) return null;
  const names: RemoteName[] = [];
  for (const entry of value) {
    if (!isRemoteName(entry)) return null;
    names.push(entry);
  }
  return names;
}

/** One player's grant off the wire, or `null`. */
function asGrant(value: unknown): RemoteGrant | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const allow = asRemoteNames(record['allow']);
  const deny = asRemoteNames(record['deny']);
  const { allowAll, autoInvite } = record;
  const sharing = asPeerGrant(record);
  if (allow === null || deny === null || sharing === null) return null;
  if (typeof allowAll !== 'boolean' || typeof autoInvite !== 'boolean') return null;
  return { allow, deny, allowAll, autoInvite, ...sharing };
}

/** Every character on disk, and whether a session is open for it. */
function profileSummaries(): ProfileSummary[] {
  return (profiles?.profiles ?? []).map((profile) => ({
    id: profile.id,
    name: profile.name,
    accent: profile.accent,
    theme: profile.config.ui.theme,
    loaded: host?.has(profile.id) ?? false,
    ownWindow: workspace?.inOwnWindow(profile.id) ?? false,
    target: profile.target,
    serverName: profile.serverName,
    remotes: profile.config.automation.remotes,
    restTo: profile.config.automation.health.restTo,
    restBelow: profile.config.automation.health.restBelow,
    runBelow: profile.config.automation.safety.retreat.belowHealth,
    supplies: profile.config.automation.supplies,
    drop: { items: profile.config.automation.drop.items },
    sell: profile.config.automation.sell,
    stash: profile.config.automation.stash,
    keys: profile.config.keys
  }));
}

/**
 * The characters whose *tabs* live in one window.
 *
 * Not the same question as which sessions a window is attached to: attachment
 * is about where bytes are pushed, ownership is about whose rail a character
 * appears in. A window can show a character it does not own — that is a pane —
 * and must not have a tab for one that lives somewhere else.
 */
function summariesFor(windowId: number): SessionSummary[] {
  const all = host?.summaries ?? [];
  if (!workspace) return all;
  /*
   * In the *workspace's* order, not the host's.
   *
   * This used to filter `all` against a `Set`, which quietly threw away the one
   * thing `sessionsFor` is documented to return — the characters "in rail
   * order". The rail could be dragged into an order, the order was written to
   * `workspace.json`, and every republish put it back the way the profile
   * directory happened to sort.
   */
  const summaries = new Map(all.map((entry) => [entry.id, entry] as const));
  // Characters controlled from here sit on the main rail, after this install's own.
  const remote =
    windowId === (platform.mainWindowId() ?? windowId) ? (peers?.remoteSummaries() ?? []) : [];
  return workspace
    .sessionsFor(windowId)
    .map((id) => summaries.get(id))
    .filter((entry): entry is SessionSummary => entry !== undefined)
    .concat(remote);
}

/**
 * Republishes both rosters.
 *
 * The session roster is per window and the profile roster is not: which
 * characters *exist* is the same everywhere, and which of them this window
 * shows tabs for is not.
 */
function publishRosters(): void {
  for (const windowId of windows.ids()) {
    windows.toWindow(windowId, Push.sessions, summariesFor(railOf(windowId)));
  }
  push(Push.profiles, profileSummaries());
}

/**
 * Whose rail a view draws.
 *
 * On the desktop a window's rail is its own: ownership is per window, and
 * that is what popping a character out moves. A host with no second window
 * (`platform.windows === null`) has one rail and every view is a view of it
 * — a second browser tab is another look at the same client, not another
 * window to own characters — so every view draws the rail the workspace
 * calls main. Asked here, once, rather than at each of the seven places a
 * window id reaches the workspace.
 */
function railOf(windowId: number): number {
  if (platform.windows !== null) return windowId;
  return platform.mainWindowId() ?? windowId;
}

/** The roster for whoever asked: their rail's, or everybody's for a caller no window claims. */
function rosterFor(caller: Caller): SessionSummary[] {
  if (caller.windowId === -1) return host?.summaries ?? [];
  return summariesFor(railOf(caller.windowId));
}

/**
 * Hands the options store what the directories beside it say.
 *
 * Servers and the loops everybody may walk are files now, and everything that
 * reads a configuration asks `ConfigStore` for one — so they are folded in
 * there rather than at each call site, and a change to either republishes the
 * configuration exactly as an edit to the options file does.
 */
function publishTree(): void {
  config?.setExtras({
    servers: servers?.servers ?? [],
    loops: loops?.globalLoops ?? []
  });
}

function createServers(): ServerStore {
  const store = new ServerStore(home, (message) => announce('servers', message));
  store.on('change', publishTree);
  store.watch();
  return store;
}

function createLoops(): LoopStore {
  const store = new LoopStore(home, (message) => announce('loops', message));
  store.on('change', () => {
    publishTree();
    // A server's or a character's loops are not part of the base, so a change
    // to one reaches the characters only by re-resolving them.
    profiles?.refresh();
  });
  store.watch();
  return store;
}

function createProfiles(): ProfileStore {
  const store = new ProfileStore({
    directory: home.profilesDir,
    base: () => config?.source ?? {},
    /*
     * What the two narrower directories lend this character: its server's
     * loops, then its own. Read through rather than captured, so a file
     * written while the client is running reaches the next resolution.
     */
    loopsFor: (id, serverName) => {
      const serverId = servers?.idFor(serverName);
      return mergeLoops(
        serverId === undefined ? [] : (loops?.forServer(serverId) ?? []),
        loops?.forProfile(id) ?? []
      );
    },
    mobRulesBeneath: () => megamudMonsters().all(),
    // A key or an alias of its own that does not load, or one that loops through Global's.
    resolved: (id, raw, profile) => {
      const base = config?.source ?? {};
      for (const message of refusedEntries.freshFor(id, profile.name, raw, base)) notice(message);
    }
  });

  store.ensureDirectory();
  store.on('change', (snapshot) => {
    // A file that has come back is a character the player wants again; leaving
    // it in `unloaded` would make re-adding it silently do nothing.
    // Not while a file fails to parse: that character is missing for now, not gone.
    if (snapshot.errors.length === 0) {
      for (const id of unloaded.all()) {
        if (!snapshot.profiles.some((profile) => profile.id === id)) unloaded.delete(id);
      }
    }
    syncSessions(snapshot);
    publishRosters();
    // A row shared or pinned, or a character added or gone.
    peers?.refresh();
  });
  store.watch();
  return store;
}

/**
 * The internal settings file: beside the options file, like everything the
 * client keeps, so `MUDENGINE_CONFIG` relocates it too. Hot-reloaded, and a
 * change reaches every session the way an options change does.
 */
function createInternal(): InternalStore {
  /*
   * Brought up to the template first, exactly as the options file is.
   *
   * This file is copied once and never again, so every block added to the
   * template afterwards was invisible to anybody who had already run the
   * client — and the block *is* the documentation here: `toolbar.pinned` names
   * every button there is and says how to change the row. The defaults still
   * applied, which is the shape this project has a name for: a setting nobody
   * can see is a setting nobody uses.
   *
   * `reconcileWithTemplate` only ever adds a whole absent top-level block, so
   * nothing the user has written is touched.
   */
  const brought = reconcileWithTemplate(home.internal, internalTemplate());
  if (brought.added.length > 0) {
    notice(t('app.config.internalTemplateAdded', { added: brought.added.join(', ') }));
  }
  if (brought.error !== null) {
    notice(t('app.config.templateReconcileFailed', { error: brought.error }));
  }

  const store = new InternalStore({
    file: home.internal,
    template: internalTemplate(),
    onError: (message) => announce('internal', message)
  });
  /*
   * The tuning block is process-wide rather than threaded, so it is set here
   * on the first read and again on every change — see `app/tuning.ts` for why
   * it is a lookup rather than a constructor argument.
   */
  setTuning(store.config.tuning);
  store.on('change', () => {
    setTuning(store.config.tuning);
    host?.reconfigure();
    // The palette reads it too, so a saved edit reaches every window.
    push(Push.internal, store.config);
  });
  store.watch();
  return store;
}

/**
 * The settings editor over the live stores: every read and write goes to the
 * store holding the file, so the sessions and every window have a change
 * before the file is written (todo 137). Before the stores are up it reads
 * and writes the disk.
 */
function settingsEditor(spells?: SettingsEditorOptions['spells']): SettingsEditor {
  return new SettingsEditor({ home, spells, stores: settingsStores() });
}

function settingsStores(): SettingsStores | undefined {
  const [options, characters, realms, laps] = [config, profiles, servers, loops];
  if (!options || !characters || !realms || !laps) return undefined;
  return {
    files: routeFiles([options.files, characters.files, realms.files, laps.files]),
    servers: () => realms,
    loops: () => laps
  };
}

/**
 * The art server's client, the stores on disk and a keeper per character for
 * portraits and room pictures (todo 20261019-0931-01, 20261020-2015-01). A
 * build made without the registration secret says so once while either is on.
 */
function createArt(): Art {
  const settings = (): ArtConfig => config?.config.art ?? DEFAULT_ART;
  if (ART_BUILD_SECRET === null && (settings().enabled || settings().rooms)) {
    announce('art', t('art.noBuildSecret'), 'log');
  }
  return wireArt({
    home,
    settings,
    tuning,
    buildSecret: ART_BUILD_SECRET,
    worker: artWorker,
    roomIndex: path.join(resourcesDir(), 'art', 'room-index.json'),
    publishPortrait: (id, view) => windows.toAll(Push.portrait, { session: id, payload: view }),
    publishRoom: (id, view) => windows.toAll(Push.roomArt, { session: id, payload: view }),
    say: (id, message) => pushNotice({ session: id, message }),
    record: (id, text) => host?.get(id)?.debug.action('art', text),
    announce: (message) => announce('art', message, 'log')
  });
}

/** One toolbar switch, a remote control's included; the refusal, or null. */
function setSwitch(session: SessionId, name: AutomationSwitch, on: boolean): string | null {
  // A held switch is the session's for now (`SessionSwitches`); the file never states it.
  if (isHeldSwitch(name)) {
    const manager = host?.get(session)?.manager;
    manager?.switches.set(name, on);
    return manager === undefined ? t('app.automation.noSession') : null;
  }
  const result = settingsEditor().setAutomationSwitch(session, name, on);
  return result.ok ? null : result.error;
}

/** The sharing gateway's client: off until `peers.enabled` and a share (todo 20261031-1156-01). */
function createPeers(): Peers {
  return wirePeers({
    home,
    settings: () => config?.config.peers ?? DEFAULT_PEERS,
    tuning,
    buildSecret: ART_BUILD_SECRET,
    worker: artWorker,
    sessions: () =>
      (host?.ids ?? []).map((id) => ({
        id,
        realm: playedBy(id),
        grants: configFor(id).automation.remotes.players
      })),
    publish: (id, view) => windows.toAll(Push.shares, { session: id, payload: view }),
    say: (id, message) => pushNotice({ session: id, message }),
    announce: (message) => announce('peers', message, 'log'),
    handlers,
    windows,
    screen: (id, line) => {
      const manager = host?.get(id)?.manager;
      return manager === undefined ? t('app.session.notConnected') : screenLine(line);
    },
    phaseOf: (id) => host?.get(id)?.manager.state.phase ?? null,
    refused: (id, decision) => host?.get(id)?.manager.reports.decided(decision),
    nameOf: nameOfCharacter,
    rostersChanged: publishRosters,
    record: recordAction
  });
}

/** A call is about a session when its first argument names a loaded one; else it is about the client. */
function sessionNamed(candidate: unknown): string {
  return typeof candidate === 'string' && host?.has(candidate) ? candidate : '';
}

/** Into the activity record (`recordingTransport`); `''` reaches every session's. */
function recordAction(session: string, tag: string, text: string): void {
  host?.recordAction(session, tag, text);
}

function createHost(): SessionHost {
  return new SessionHost({
    worldFor: (id) => realms?.load(...realmAskedFor(id)).graph,
    // The same write the toolbar's press makes, so the toggle shows it.
    flipSwitch: (id, name, on) => settingsEditor().setAutomationSwitch(id, name, on).ok,
    // A supplies row done once found, off the list in effect, as the Self card's trash does.
    dropSupply: (id, name) => {
      const items = configFor(id).automation.supplies.items;
      return settingsEditor().setSupplies(id, withSupply(items, name, null)).ok;
    },
    // The `alias` command's read and write, the character's own file only (todo 134).
    ownAliases: (id) => settingsEditor().ownAliases(id),
    writeAlias: (id, word, line) => {
      const result = settingsEditor().setAlias(id, word, line);
      return result.ok ? null : result.error;
    },
    loopShelf: () => loopCatalogue().all(),
    partyUpdateFor: (id) => updates?.party.for(id) ?? null,
    roomCoded: (id, code) => {
      const world = worldFor(id);
      return world === undefined
        ? null
        : (nicknamesOf(world).byCode(code)?.nickname.room.at ?? null);
    },
    internal: () => internal?.config ?? DEFAULT_INTERNAL,
    loreFor,
    spellLoreFor,
    sentences,
    simulator: simulators ?? undefined,
    memoryFor: splitMemoryFor,
    fightsFor: (id) => alsoTold(fightsFor(id), (fight) => bossRecords.fought(id, fight)),
    // Read when asked: the log opens with the first fight and the realm can change.
    killsFor: (id) => async (names) => {
      const world = worldFor(id);
      return world === undefined ? new Map() : killsFrom(fightLogs.get(id), world)(names);
    },
    arrivalsFor: arrivalSources(worldFor, fightLogs, () => ({ reader: routeReader, realms })),
    legPlannerFor: planOffThread,
    harmFor,
    talkFor,
    // Beside the conversation and for the same reason: what the console
    // showed outlives the launch. `check:secrets` walks the whole home.
    backscrollFor: (id) => home.record('backscroll', id),
    backscrollSplit: backscrollSegmented,
    // Each extension's records go under the home in a folder of its own name.
    extensions: {
      loaded: () => extensions,
      home: home.root,
      // Apart from the home's own folders, whatever an extension is called.
      records: (name, id) => home.state('extension-records', name, id),
      keep: (id, writes) => {
        const result = settingsEditor().setAutomationValues(id, writes);
        return result.ok ? null : result.error;
      }
    },
    belongingsAt,
    lastRoomFor: keptOf.roomFor,
    huntRated: (id, state) => hunting?.rated(id, state),
    livesAt: keptOf.livesAt,
    playersFor,
    destinationsFor,
    playersAt,
    realmAt,
    unreadAt: (realm) => unreadFor(realmName(realm)),
    speedAt: (realm) => worldBook?.keptSpeed(realmName(realm)) ?? NOT_KEPT,
    findsFor,
    shopsFor,
    gearHabitsFor,
    descriptionsFor,
    floorFor,
    learnedLoginFor,
    sshFor: handleSsh({ home, transport: platform.transport, profileFor, notice }),
    // What the realm called itself, by the realm played, so the next session
    // built for it starts on the right world.
    realmTold: (_id, realm, word) => worldBook?.learn(realmName(realm), word),
    // Not a domain concern: see `keepSignalsWorking`.
    onConnected: keepSignalsWorking,
    removed: (id) => {
      art?.portraits.remove(id);
      art?.rooms.remove(id);
      walkPaging.forget(id);
      laps.forget(id);
      bossWatch.forget(id);
      bossRecords.forget(id);
      hunting?.forget(id);
      peers?.forget(id);
      saneDefaults().forget(id);
      // A tab closed while connected gets no socket close (`OpenRecords`).
      belongings.release(id);
      memories.release(id);
    },
    peerSheets: (id) => peers?.sheetsFor(id) ?? [],
    characterSeen: (id, state) => {
      art?.portraits.observe(id, state);
      art?.rooms.observe(id, state);
      peers?.observe(id, state);
      saneDefaults().observe(id, state);
      bossRecords.saw(id, state);
    },
    blockSeen: (id, block) => {
      art?.portraits.saw(id, block);
      bossRecords.heard(id, block);
    },
    // Before the index is read it is taken to have the room, so no look is spent on one it has.
    roomArtShipped: (realm, map, room) =>
      art !== null && (!art.shipped.ready || art.shipped.drawingOf(realm, map, room) !== null),
    roomArtHeld: () => art?.roomsHeld() ?? false,
    // Per window: which characters have tabs where is the one roster question
    // that differs between them.
    publishRoster: publishRosters,
    // Read through rather than captured: the options file is hot-reloaded and
    // profiles are watched, so a captured snapshot would pin every session to
    // the values it started with.
    configFor,
    // The realm's word for where am I, read through for `configFor`'s reason;
    // a session whose file went keeps the unstated answer, as its config does.
    wordsFor: (id) => profileFor(id) ?? UNSTATED_REALM_WORDS,
    /*
     * Whether a lost connection is dialled back, per character, read through
     * for the reason `configFor` is: profiles are watched, so switching it off
     * has to reach a session that is already counting down.
     */
    autoReconnect: (id) => profileFor(id)?.autoReconnect ?? false,
    reconnectTries: (id) => profileFor(id)?.reconnectTries ?? DEFAULT_RECONNECT_TRIES,
    // Read through for the same reason; a character with no file asks nothing, as it dials nothing.
    lowLives: (id) => profileFor(id)?.lowLives ?? 0,
    /*
     * What to call a character.
     *
     * The name the *realm* gave them wins, because that is who the player
     * thinks they are: a profile's display name is a filename until the stat
     * sheet arrives, and "Main" identifies nobody. The server comes along so
     * that two characters on two realms are told apart at a glance.
     */
    label: labelOf,
    logDirectory,
    toAttached: (channel, message) => windows.toAttached(channel, message),
    toDiagnostics: (channel, message) => windows.toDiagnostics(channel, message),
    toDebugging: (channel, message) => windows.toDebugging(channel, message),
    toBlockReaders: (channel, message, all) => windows.toBlockReaders(channel, message, all),
    toShowing: (channel, message, all) => windows.toShowing(channel, message, all),
    toAll: (channel, payload) => windows.toAll(channel, payload),
    notice: pushNotice
  });
}

/**
 * Whether the window is drawn by the GPU, said out loud when it is not.
 *
 * Nothing about the client changes when Chromium falls back to software
 * compositing — the same code runs, the same frames are asked for — and
 * nothing on screen says so. What changes is that every frame is composed on
 * a CPU: the console's WebGL canvas is read back, every glass surface is
 * blurred in software, and a typed character comes back a hundred and fifty
 * milliseconds later. Measured on a virtual display with `npm run
 * profile:ui`, where that is the whole of the difference between the window
 * being fluid and the window crawling; a driver, a sandbox or a launch flag
 * can put a real desktop in the same state, and somebody in it would
 * otherwise read the client as slow rather than the machine as unaccelerated.
 *
 * Once per window, because each window has its own console and a character
 * popped out later deserves the same sentence; once per process on stdout,
 * because the record needs it once. Only a status Chromium has actually
 * *decided* is software counts — `disabled_software`, `unavailable_software`
 * and their kin. `unknown` is not a decision, and stating it as one would be
 * the reassuring guess in the other direction: an alarm nobody can clear.
 * A host with nothing composing here — a browser tab draws itself on its own
 * machine — answers null, and nothing is said: absence is not a verdict.
 */
const compositingReportedTo = new Set<number>();
let compositingLogged = false;
function reportSoftwareCompositing(to: Caller): void {
  if (compositingReportedTo.has(to.windowId)) return;
  const status = platform.gpu();
  if (status === null) return;
  if (!/^(disabled|unavailable)/.test(status.compositing)) return;
  compositingReportedTo.add(to.windowId);
  const message = t('app.gpu.softwareCompositing', {
    compositing: status.compositing,
    rasterization: status.rasterization,
    webgl: status.webgl
  });
  const payload: Notice = { session: null, message };
  to.send(Push.notice, payload);
  if (!compositingLogged) {
    compositingLogged = true;
    console.warn(`gpu: ${message}`);
  }
}

function registerIpc(): void {
  const { handle, on } = platform.transport;

  on(Send.clientReady, (caller) => {
    updates?.started();
    /*
     * Replay to the window that just mounted, not to all of them: this is the
     * state a fresh renderer is missing, and the others already have it.
     */
    if (host) caller.send(Push.sessions, rosterFor(caller));
    caller.send(Push.profiles, profileSummaries());
    if (config) {
      caller.send(Push.config, forWindow(config.snapshot));
    }
    reportSoftwareCompositing(caller);
  });

  // Typed input, from a window with the character's tab, and text or refused out loud.
  on(Send.input, (caller, session: SessionId, data: unknown) => {
    const slot = typedFromItsTab(caller, session);
    const line = slot === null ? null : typedText(caller, session, data);
    if (slot !== null && line !== null) slot.manager.send(line);
  });

  // Parsed again in main, with the same two checks as a typed line.
  on(Send.macro, (caller, session: SessionId, data: unknown) => {
    const slot = typedFromItsTab(caller, session);
    const line = slot === null ? null : typedText(caller, session, data);
    if (slot !== null && line !== null) slot.manager.sendMacro(line);
  });

  on(Send.dropMacro, (caller, session: SessionId) => {
    typedFromItsTab(caller, session)?.manager.dropTyped();
  });

  // Parsed: a size that is not one would throw in the NAWS timer, or report 0x0.
  on(Send.resize, (_caller, session: SessionId, size: unknown) => {
    const parsed = asTerminalSize(size);
    if (parsed !== null) host?.get(session)?.manager.resize(parsed);
  });

  // The window keeps a card's settings; `recordingTransport` has already
  // written this call to the character's activity log, which is all main does.
  on(Send.cardSettings, () => undefined);
  // The same: the window asked a follower's player, and this is the answer's record.
  on(Send.followerAnswer, () => undefined);

  on(Send.lostEnter, (_caller, session: SessionId, report: unknown) => {
    const lost = asLostEnter(report);
    if (lost !== null) host?.get(session)?.capture?.lostEnter(lost);
  });

  // Which feeds and characters this window says it reads, and so which pushes it is sent.
  handleFeeds({
    transport: platform.transport,
    windows,
    onScreen: (id) => {
      const manager = host?.get(id)?.manager;
      return manager === undefined ? null : onScreen(manager);
    }
  });

  // ------------------------------------------------------------- per session

  /*
   * Where a character connects is a property of the character, so the renderer
   * does not have to know an address to dial one. An explicit target is the
   * ad-hoc path — the palette's saved servers — and it is not written back to
   * the profile: connecting somewhere once is not the same as moving house.
   */
  handle(Invoke.connect, (_caller, session: SessionId, target?: unknown) => {
    /*
     * An explicit target is parsed before it reaches the socket layer, where a
     * malformed port is a throw rather than a refusal. Omitting it is the
     * ordinary path — the character's own file says where it plays.
     */
    const asked = target === undefined ? null : asConnectionTarget(target);
    if (target !== undefined && asked === null) {
      notice(t('app.connect.invalidTarget'), session);
      return host?.get(session)?.manager.state ?? null;
    }
    /*
     * No target and no file to say where this character plays is a refusal,
     * not a fallback onto the global `connection:` block: that block is what a
     * *new realm* starts with, and a tab that quietly dialled it would be a tab
     * dialling somewhere the player never chose. Reachable only for a session
     * whose file has gone while it was connected.
     */
    const where = asked ?? profileFor(session)?.target ?? null;
    if (where === null) {
      notice(t('app.connect.noCharacterFile', { id: session }), session);
      return host?.get(session)?.manager.state ?? null;
    }
    return host?.connect(session, where);
  });
  /*
   * Through the host rather than straight at the manager, because pressing
   * Disconnect also calls off a redial that is already scheduled. A character
   * sitting at a closed socket with a retry pending has nothing for the manager
   * to close, and this is the one way to say *stop trying*. See `Reconnect`.
   */
  handle(Invoke.disconnect, (_caller, session: SessionId) => host?.disconnect(session) ?? null);
  handle(
    Invoke.getState,
    (_caller, session: SessionId) => host?.get(session)?.manager.state ?? null
  );
  handle(
    Invoke.getTelnetLog,
    (_caller, session: SessionId) => host?.get(session)?.manager.log ?? []
  );
  handle(Invoke.getLines, (_caller, session: SessionId) => host?.get(session)?.manager.lines ?? []);
  // The realm the session plays now, or where its file says it plays. Read
  // without creating a tally: only a line seen in a realm starts one.
  handle(
    Invoke.getUnread,
    (_caller, session: SessionId) => unreadBooks.get(playedBy(session))?.list() ?? []
  );
  handle(Invoke.getDebug, (_caller, session: SessionId) => {
    const slot = host?.get(session);
    if (!slot) return { records: [], dropped: 0 };
    return { records: slot.debug.all, dropped: slot.debug.lost };
  });

  /*
   * The bug report, written by main into the `logs/` directory
   * `check:secrets` walks (`session/BugReport.ts`), named after the character
   * and the moment so two reports in an evening can be told apart.
   */
  handle(Invoke.saveDebug, async (caller, session: SessionId): Promise<DebugSave> => {
    const slot = host?.get(session);
    if (!slot) return { error: t('app.debug.noSession') };
    const who = labelOf(session);
    try {
      return await writeBugReport({
        directory: logDirectory(),
        slug: fileSlug(who.name),
        header: {
          title: t('app.debug.reportTitle'),
          version: appVersion(),
          platform: `${process.platform} ${process.arch}, ${platform.runtime}`,
          character: who.name,
          realm: who.server.length > 0 ? who.server : t('app.debug.realmUnknown'),
          at: Date.now(),
          dropped: slot.debug.lost
        },
        character: slot.manager.character,
        automation: slot.manager.automation,
        build: worldFor(session)?.info.build ?? null,
        records: slot.debug.all,
        // Every configured password, not only this character's: a report is
        // sent to somebody else, and no account of the player's belongs in it.
        secrets: configuredSecrets([
          { owner: t('app.debug.globalOwner'), config: config?.config ?? DEFAULT_CONFIG },
          ...(profiles?.profiles ?? []).map(accountOf)
        ]),
        deliver: (file) => platform.deliver(caller, file)
      });
    } catch (error) {
      // Said out loud rather than swallowed: a save button that quietly did
      // nothing is worse than one that reports why it could not.
      return { error: errorMessage(error) };
    }
  });

  handle(
    Invoke.getCharacter,
    (_caller, session: SessionId) => host?.get(session)?.manager.character ?? EMPTY_CHARACTER
  );
  handle(
    Invoke.getWalk,
    (_caller, session: SessionId) => host?.get(session)?.manager.walkPush.progress ?? IDLE_WALK
  );
  handle(
    Invoke.getAutomation,
    (_caller, session: SessionId) => host?.get(session)?.manager.automation ?? EMPTY_AUTOMATION
  );
  // The extensions installed, and one of a card's buttons (todo 84).
  handle(Invoke.listExtensions, (): ExtensionInfo[] => [
    ...extensions.map(({ manifest }): ExtensionInfo => ({
      name: manifest.name,
      title: manifest.title,
      page: manifest.ui === undefined ? null : platform.extensionPage(manifest.name),
      loaded: true
    })),
    ...extensionsOff.map(({ name, title }): ExtensionInfo => ({
      name,
      title,
      page: null,
      loaded: false
    }))
  ]);
  handle(
    Invoke.extensionAction,
    async (_caller, session: SessionId, name: unknown, action: unknown, args: unknown) => {
      const manager = host?.get(session)?.manager;
      if (manager === undefined || typeof name !== 'string' || typeof action !== 'string') {
        return {
          refusal:
            manager === undefined ? t('app.profiles.noSuchCharacter') : t('extensions.badCall')
        };
      }
      return manager.extensions.action(name, action, Array.isArray(args) ? args : []);
    }
  );
  handle(Invoke.setTask, (_caller, session: SessionId, task: unknown, on: unknown) => {
    const manager = host?.get(session)?.manager;
    if (manager === undefined) return t('app.profiles.noSuchCharacter');
    const id = asTaskId(task);
    if (id === null || typeof on !== 'boolean') return t('tasks.badCall');
    return manager.tasks.set(id, on);
  });

  /**
   * Who is walking, for pricing a route against them.
   *
   * One reading for every route a window asks for — the route panel's and the
   * loop builder's — so a door graded one way on the panel and another way in
   * the builder cannot happen. A character nobody has read the sheet of is
   * priced as one that can force nothing, which is `edgePenalty`'s own rule.
   */
  /** A lair's level for the session's character, off its odds book (todo 03). */
  const lairLevelOf =
    (session: SessionId): LairLevel =>
    (room) => {
      const odds = host?.get(session)?.manager?.odds.lair(room);
      return odds?.kind === 'run' ? odds.survival.level : null;
    };
  // A character with no session yet, priced as one that can force nothing (`edgePenalty`).
  const nobody: Traveller = { level: null, strength: null, pickSkill: undefined, wealth: null };
  // The builder drafts as the lap will walk, by distance and passability: see
  // the header of `loopDraft.ts`.
  const lapTravellerOf = (session: SessionId): Traveller => {
    const manager = host?.get(session)?.manager;
    return manager ? manager.lap.lapTraveller(manager.character) : nobody;
  };

  /*
   * The session, placed first where its realm can say (todo 812, `Locating`),
   * then looked up afresh: the wait may outlive the tab. A room still unplaced
   * is refused by the plan in its own words, as it was before.
   */
  const placedFirst = async (session: SessionId): Promise<SessionSlot | undefined> => {
    await host?.get(session)?.manager.locating.placed();
    return host?.get(session);
  };

  /*
   * One remembered set of drafts per session, so a pick costs its own leg
   * rather than a plan of the whole way from scratch on main's thread.
   */
  const drafts = new Map<SessionId, LoopDraftCache>();

  /* A route in the Map card's pages, cut on the flat placement every map draws. */
  const pagesFor = (
    session: SessionId,
    world: WorldGraph,
    route: Route,
    start: RoomId
  ): RoutePage[] => {
    const maps = pageMapsOf(world, lairLevelOf(session));
    const packing = {
      stretches: tuning().world.routePageStretches,
      steps: tuning().world.routePageSteps
    };
    return pagesOf(route, start, maps, packing);
  };

  handleRouteReads({
    transport: platform.transport,
    hasRooms: (id) => (worldFor(id)?.size ?? 0) > 0,
    placed: async (id) => (await placedFirst(id))?.manager,
    nameOf: (id, room) => {
      const world = worldFor(id);
      return world === undefined ? null : nicknamesOf(world).nameOf(room);
    },
    plan: (id, ask) => planOffThread(id)(ask),
    record: (id, text) => recordAction(id, 'route', text)
  });

  handleRouteBoxes({
    transport: platform.transport,
    maps: (id) => {
      const world = worldFor(id);
      return world === undefined ? null : pageMapsOf(world, lairLevelOf(id));
    }
  });

  /* The Map card's preview between two named rooms: answers offline, priced as the route panel's. */
  handle(
    Invoke.routeBetween,
    (_caller, session: SessionId, from: unknown, to: unknown): RoutePages => {
      const world = worldFor(session);
      if (!world || world.size === 0) {
        return { route: unrouted(t('app.route.noRealmData')), legs: [] };
      }
      const [start, goal] = asRoomIds([from, to], 2) ?? [];
      if (start === undefined || goal === undefined) {
        return { route: unrouted(t('app.route.invalidPayload')), legs: [] };
      }
      const manager = host?.get(session)?.manager;
      const planned = manager?.leg(start, goal) ?? worldLeg(world, start, goal, nobody);
      const route = typeof planned === 'string' ? unrouted(planned) : planned;
      return { route, legs: pagesFor(session, world, route, start) };
    }
  );

  /*
   * The walk under way, paged from the room the character stands in, with the
   * step count it was paged at so the card can follow the walk along it.
   */
  handle(Invoke.walkPages, (_caller, session: SessionId): WalkPages => {
    const world = worldFor(session);
    return walkPaging.first(session, host?.get(session)?.manager.walker, (route, start) =>
      world ? pagesFor(session, world, route, start) : null
    );
  });
  handle(Invoke.walkPage, (_caller, session: SessionId, paging: unknown, index: unknown) =>
    walkPaging.later(session, paging, index)
  );

  /*
   * A loop being built by hand, planned. Parsed rather than trusted: every
   * room on the way is one A* pass on this thread, so the list is bounded by
   * the same ceiling a loop payload has (the card refuses the click before
   * it gets here), and an entry that is not a room is refused outright —
   * skipping it would plan a different loop from the one on the screen.
   * Planned as a lap walks — by distance and passability, without the
   * corridors it prefers — so the way drawn is the way the reduction
   * reproduces and the way the lap walks; see the header of `loopDraft.ts`.
   */
  /*
   * MegaMUD path files read against the session's realm. Parsed, not
   * trusted: the list and each file's size are bounded, because every room a
   * path walks is a lookup and the reduction is an A* pass per room on this
   * thread. Nothing is written; the builder draws the picks and the player
   * files them.
   */
  handle(Invoke.importMegamud, (_caller, session: SessionId, files: unknown) => {
    const world = worldFor(session);
    if (!world || world.size === 0) throw new Error(t('app.loop.importNoRealm'));
    if (!Array.isArray(files) || files.length > MEGAMUD_FILES_MAX) {
      throw new Error(t('app.loop.importTooMany', { max: MEGAMUD_FILES_MAX }));
    }
    const traveller = lapTravellerOf(session);
    return files.map((entry: unknown): MegamudPath => {
      const file = (entry as { name?: unknown } | null)?.name;
      const text = (entry as { text?: unknown } | null)?.text;
      const name = typeof file === 'string' ? file : '';
      if (typeof text !== 'string' || text.length > MEGAMUD_FILE_LIMIT) {
        return { ok: false, file: name, reason: 'header' };
      }
      return readImportedLoop(world, name, text, traveller);
    });
  });

  handle(Invoke.editableLoops, (_caller, session: SessionId) =>
    typeof session === 'string' ? editor().scopedLoops(session) : []
  );

  handle(Invoke.openLoop, (_caller, session: SessionId, value: unknown) => {
    const world = worldFor(session);
    if (!world || world.size === 0) throw new Error(t('app.loop.importNoRealm'));
    const loop = asLoop(value);
    if (loop === null) return { ok: false, file: '', reason: 'header' } satisfies MegamudPath;
    return loopPath(world, loop.name, loop);
  });

  handle(Invoke.draftLoop, (_caller, session: SessionId, rooms: unknown) => {
    const world = worldFor(session);
    if (!world || world.size === 0) return EMPTY_LOOP_DRAFT;
    const picks = asRoomIds(rooms, LOOP_LIMITS.stops);
    if (picks === null) throw new Error(t('app.loop.invalidPicks', { max: LOOP_LIMITS.stops }));
    let cache = drafts.get(session);
    if (cache === undefined) {
      cache = new LoopDraftCache();
      drafts.set(session, cache);
    }
    return cache.draft(world, picks, lapTravellerOf(session));
  });

  /*
   * Walking is an outbound action, so it goes to that session's arbiter rather
   * than sending anything from here. The route is passed back in whole because
   * the renderer has already shown it to a person: walking exactly what was
   * reviewed is the point, and re-planning here could quietly walk a different
   * one.
   */
  handle(
    Invoke.walkRoute,
    (_caller, session: SessionId, payload: unknown, run: unknown): WalkStart => {
      const slot = host?.get(session);
      if (!slot) return { refused: t('app.session.notConnected') };
      /*
       * Parsed, not trusted. This is the one payload a window sends that turns
       * into commands on the socket, so it is the one that has to be proven at
       * the boundary — a malformed route otherwise fails several frames later
       * inside the walker, where nothing on the stack says where it came from.
       */
      const route = asPressedRoute(payload);
      if (!route) return { refused: t('app.route.invalidPayload') };
      /*
       * Through the manager rather than straight at the walker: a route the
       * player asked for is one of the two moments the supply list is consulted,
       * and the shop is visited before the route is walked. And it is the one
       * route that can have gone stale while somebody read it, so it goes
       * through `walkPlan`, which redraws it rather than refusing. See both.
       */
      return slot.manager.walkPlan(route, run === true);
    }
  );
  /*
   * Collect what a door wants, then walk the way through it (todo 07).
   *
   * Parsed, not trusted, for `walk:start`'s reason — this turns into commands
   * on a socket — and each item is checked as narrowly as the route: an id and
   * a name, both of which the realm gave the window in the first place. One
   * bad entry refuses the lot: an errand that silently dropped an item would
   * walk into the door that item opens.
   */
  handle(
    Invoke.collectThenWalk,
    (_caller, session: SessionId, items: unknown, payload: unknown, run: unknown) => {
      const slot = host?.get(session);
      if (!slot) return t('app.session.notConnected');
      const route = asPressedRoute(payload);
      if (!route) return t('app.route.invalidPayload');
      if (!Array.isArray(items) || items.length === 0 || items.length > COLLECT_ITEMS_MAX) {
        return t('app.route.invalidPayload');
      }
      const wanted: Array<{ id: number; name: string }> = [];
      for (const item of items) {
        const one = asWantedItem(item);
        if (one === null) return t('app.route.invalidPayload');
        wanted.push(one);
      }
      return slot.manager.moves.collectThenWalk(wanted, route, run === true);
    }
  );
  // One item, parsed as narrowly as `collectThenWalk`'s entries.
  handle(Invoke.acquireItem, (_caller, session: SessionId, item: unknown) => {
    const slot = host?.get(session);
    if (!slot) return t('app.session.notConnected');
    const wanted = asWantedItem(item);
    if (wanted === null) return t('app.route.invalidPayload');
    return slot.manager.moves.acquireItem(wanted);
  });
  /*
   * The one play button and the one stop button.
   *
   * A character is routing, looping or stopped, and *stop* means the same
   * thing in all three sentences — so main is asked to start or to stop, and
   * decides for itself which of the two it is. See `src/shared/movement.ts`
   * and `SessionManager.startMoving`.
   *
   * `loop` is what the card's picker says and `confirmed` is the answer to the
   * one question play can ask back. Both parsed, not trusted: this turns into
   * commands on a socket.
   */
  handle(
    Invoke.startMoving,
    async (
      _caller,
      session: SessionId,
      loop: unknown,
      confirmed: unknown
    ): Promise<MovementStart> => {
      if (loop !== null && typeof loop !== 'string') return { refused: t('app.loop.invalidName') };
      /*
       * `confirmed` is the **figure** the window was shown and the player
       * agreed to, never a flag: main measures again and asks afresh if the
       * journey has grown since. Anything that is not a finite number is *not
       * agreed to*, which is the safe reading of a malformed payload.
       */
      const agreed = typeof confirmed === 'number' && Number.isFinite(confirmed) ? confirmed : null;
      // Refused first where no room would change the answer, then placed (`Play`, todo 762).
      const answer = await playPlaced(() => host?.get(session)?.manager, loop, agreed);
      // A loop the picker named and play started is a loop started by name (todo 28).
      if (loop !== null && answer !== null && 'started' in answer) {
        loopHistoryFor(session).remember(loop);
      }
      return answer ?? { refused: t('app.session.notConnected') };
    }
  );
  /*
   * Searching the area (`AreaSearch`): the radius and the searches parsed and
   * held to `tuning.areaSearch`'s bounds, since they turn into a walk and
   * commands on a socket.
   */
  const areaBound = (value: unknown, most: number): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= most
      ? value
      : null;
  handle(
    Invoke.previewAreaSearch,
    (_caller, session: SessionId, radius: unknown): AreaSearchPreview => {
      const manager = host?.get(session)?.manager;
      const bounds =
        manager?.areaSearch.limits() ??
        areaLimits(DEFAULT_CONFIG.automation.search, tuning().areaSearch);
      const steps = radius === null ? null : areaBound(radius, bounds.maxRadius);
      if (manager === undefined || (radius !== null && steps === null)) {
        const refused =
          manager === undefined ? t('app.session.notConnected') : t('app.area.invalid');
        return { ...bounds, combatOff: null, plan: { refused } };
      }
      return manager.areaSearch.preview(steps);
    }
  );
  handle(
    Invoke.searchArea,
    (_caller, session: SessionId, radius: unknown, searches: unknown): string | null => {
      const manager = host?.get(session)?.manager;
      if (manager === undefined) return t('app.session.notConnected');
      const { maxRadius, maxSearches } = manager.areaSearch.limits();
      const steps = areaBound(radius, maxRadius);
      const times = areaBound(searches, maxSearches);
      if (steps === null || times === null) return t('app.area.invalid');
      return manager.areaSearch.start(steps, times, manager.character);
    }
  );
  handleFinds({
    transport: platform.transport,
    session: (id) => {
      const manager = host?.get(id)?.manager;
      if (manager === undefined) return undefined;
      const { find, catalog, houseSort, houseReport } = manager.hostTrips;
      return { character: () => manager.character, find, catalog, houseSort, houseReport };
    }
  });
  // A cash run (`CashRun`): the tokens for the dialog, and its ask parsed at the boundary.
  handle(Invoke.cashRunTokens, (_caller, session: SessionId): CashRunToken[] => {
    const manager = host?.get(session)?.manager;
    return manager === undefined ? [] : manager.hostTrips.cash.offered(manager.character);
  });
  handle(Invoke.startCashRun, (_caller, session: SessionId, ask: unknown): string | null => {
    const manager = host?.get(session)?.manager;
    if (manager === undefined) return t('app.session.notConnected');
    const parsed = asCashRunAsk(ask);
    if (parsed === null) return t('app.cashRun.invalid');
    return manager.hostTrips.cash.start(parsed, manager.character);
  });
  handle(Invoke.stopMoving, (_caller, session: SessionId) => {
    host?.get(session)?.manager.stopMoving();
  });
  // Only a loaded character's: a stray id makes no keeper.
  handle(Invoke.portrait, (_caller, session: unknown) =>
    typeof session === 'string' && host?.has(session) && art !== null
      ? art.portraits.view(session)
      : NO_PORTRAIT
  );
  handle(Invoke.shares, (_caller, session: unknown) =>
    typeof session === 'string' && peers !== null ? peers.view(session) : NO_SHARES
  );
  handle(Invoke.roomArt, (_caller, session: unknown) =>
    typeof session === 'string' && host?.has(session) && art !== null
      ? art.rooms.view(session)
      : NO_ROOM_ART
  );
  handlePartyMoves(platform.transport, (session) => host?.get(session)?.manager.moves);
  handleLeftBehind(platform.transport, (session) => host?.get(session)?.manager.leftBehind);
  /*
   * Back: one room the way the character came. `confirmed` is read exactly as
   * `move:start` reads it — the figure the window was shown, never a flag —
   * because this asks the same question back when the way is not one step.
   */
  handle(Invoke.stepBack, (_caller, session: SessionId, confirmed: unknown): MovementStart => {
    const slot = host?.get(session);
    if (!slot) return { refused: t('app.session.notConnected') };
    const agreed = typeof confirmed === 'number' && Number.isFinite(confirmed) ? confirmed : null;
    return slot.manager.stepBack(agreed);
  });
  /*
   * A loop is named rather than passed: unlike a route, nothing has been shown
   * to a person to walk *exactly*, and the loop the character should run is
   * the one their own options file defines under that name.
   */
  handle(
    Invoke.listLoops,
    (_caller, session: SessionId) =>
      host?.get(session)?.manager.heldLoops.map((loop) => ({
        name: loop.name,
        stops: loop.stops.length
      })) ?? []
  );
  handle(Invoke.startLoop, async (_caller, session: SessionId, name: unknown, run: unknown) => {
    if (typeof name !== 'string') return t('app.loop.invalidName');
    // Found before the wait: a name that is no loop is not worth an `rm`.
    if (!host?.get(session)) return t('app.session.notConnected');
    const loop = host.get(session)?.manager.loopNamed(name);
    if (!loop) return t('app.loop.notFound', { name });
    const slot = await placedFirst(session);
    if (!slot) return t('app.session.notConnected');
    // Through the manager: one movement at a time, so a lap starting takes the
    // character off whatever route it was walking, out loud.
    const answer = slot.manager.startLoop(loop, run === true);
    if ('refused' in answer) return answer.refused;
    loopHistoryFor(session).remember(loop.name);
    return null;
  });
  // Newest first, and only names the character still has a loop by (todo 28).
  handle(Invoke.recentLoops, (_caller, session: SessionId): string[] => {
    const manager = host?.get(session)?.manager;
    if (manager === undefined) return [];
    return loopHistoryFor(session).latest(
      (name) => manager.loopNamed(name) !== undefined,
      tuning().records.recentLoopsShown
    );
  });
  /*
   * Walk a loop that is not in this character's options at all.
   *
   * `loop:start` addresses a loop by *name*, resolved against the character's
   * own resolved config — which is right for the palette and the card, whose
   * lists are that config. The Loops modal browses the shipped shelf, and its
   * `Don't keep it` destination means precisely a loop that was never written
   * anywhere: there is no name for `loopNamed` to find, and filing one in
   * order to start it and then deleting it would be a write into the user's
   * tree on a path that promised not to make one.
   *
   * `LoopRunner.start` has always taken the loop itself and never a name, so
   * this is the runner's own shape rather than a new capability. Parsed, not
   * trusted: it crossed the wire.
   */
  handle(Invoke.runLoop, async (_caller, session: SessionId, loop: unknown, run: unknown) => {
    const parsed = asLoop(loop);
    if (parsed === null) return t('app.loop.invalidLoop');
    const slot = await placedFirst(session);
    if (!slot) return t('app.session.notConnected');
    const answer = slot.manager.startLoop(parsed, run === true);
    return 'refused' in answer ? answer.refused : null;
  });
  const lapLeg = lapLegOffThread((id) => host?.get(id)?.manager.lap, planOffThread, recordAction);
  handleLoopPreview({
    transport: platform.transport,
    placed: async (id) => (await placedFirst(id))?.manager,
    room: (id, room) => worldFor(id)?.byId(room),
    lapLeg
  });
  handleWalked({ transport: platform.transport, slot: (id) => host?.get(id), lapLeg });
  /*
   * The loops whose lap walks through the room the character stands in. One
   * index per session over the shelf and the character's own loops, each leg
   * the session's own lap leg, so a room is listed when the running lap would
   * walk it (`SessionLaps.through`); `mapFirst` answers once the room's map's
   * loops are planned.
   */
  handle(
    Invoke.loopThrough,
    async (_caller, session: SessionId, mapFirst: unknown): Promise<LoopsThrough> => {
      await placedFirst(session);
      return laps.through(session, mapFirst === true);
    }
  );
  handle(Invoke.reverseLoop, (_caller, session: SessionId) => {
    const slot = host?.get(session);
    if (!slot) return t('app.session.notConnected');
    return slot.manager.loops.reverse();
  });
  /*
   * The shelf, not a character's list — so it takes no session, unlike every
   * other loop channel here. The settings screen asks for it when its picker
   * opens; the catalogue reads the shipped file once and keeps it.
   */
  handle(Invoke.loopCatalogue, () => loopCatalogue().all());

  // ------------------------------------------------------ sessions & windows

  handle(Invoke.listSessions, (caller) => rosterFor(caller));

  /*
   * Moving a character between windows.
   *
   * The session does not move — it never moves, it is in main — so this is a
   * change of *which rail has a tab for it* and nothing else. No socket is
   * touched, no state is rebuilt, and the backscroll replays on attach exactly
   * as it does for a renderer reload (docs/profiles.md §7.4).
   */
  handle(Invoke.popOut, (caller, session: SessionId) => {
    /*
     * A host with no second window refuses, in words the tab can show. The
     * window does not offer the command there either (`api.host`), and both
     * halves exist on purpose: a command that is found and does nothing is
     * worse than one that cannot be found.
     */
    if (platform.windows === null) return t('app.window.noSecondWindow');
    if (!workspace || !host?.has(session)) return t('app.profiles.noSuchCharacter');
    // The last character in a window has nowhere useful to go: popping it out
    // would leave an empty window behind and a new one with one tab, which is
    // the same arrangement with an extra frame around it.
    if (caller.windowId !== -1 && summariesFor(caller.windowId).length <= 1) {
      return t('app.window.onlyCharacterHere');
    }
    const popped = platform.windows.open([session]);
    if (popped === null) return t('app.window.createFailed');
    publishRosters();
    return null;
  });

  /*
   * Everybody back here, and close whatever is left empty.
   *
   * Addressed to the *asking* window rather than to the main one: somebody who
   * ran this from a pop-out meant that window, and moving their characters to a
   * window they are not looking at would be the client deciding for them.
   */
  // A desktop notification clicked; a browser tab raises itself and never asks.
  handle(Invoke.raiseWindow, (caller) => {
    if (platform.windows === null || caller.windowId === -1) return;
    platform.windows.focus(caller.windowId);
  });

  handle(Invoke.gatherWindows, (caller) => {
    if (platform.windows === null) return t('app.window.noSecondWindow');
    if (!workspace || !host) return t('app.window.nothingToGather');
    if (caller.windowId === -1) return t('app.window.unknownCaller');
    for (const entry of host.summaries) workspace.move(entry.id, caller.windowId);
    workspace.save();
    publishRosters();
    for (const windowId of windows.ids()) {
      if (windowId === caller.windowId) continue;
      if (summariesFor(windowId).length === 0) platform.windows.close(windowId);
    }
    return null;
  });

  /*
   * The rail was dragged into a new order.
   *
   * The *session* does not move, the same way popping out does not move one:
   * this changes which order a window's tabs are drawn in and nothing else. The
   * asking window is the one reordered — a rail belongs to the window it is
   * drawn in — and `Workspace.reorder` honours only the tabs that window
   * actually owns, so a stale list arriving from a renderer cannot adopt
   * somebody else's character.
   *
   * Republished afterwards rather than trusted: the renderer's optimistic
   * order and main's answer must be the same list, and main's is the one that
   * was written down.
   */
  handle(Invoke.reorderSessions, (caller, order: SessionId[]) => {
    if (!workspace) return;
    if (caller.windowId === -1) return;
    workspace.reorder(railOf(caller.windowId), order);
    workspace.save();
    publishRosters();
  });

  handle(Invoke.popIn, (_caller, session: SessionId) => {
    if (platform.windows === null) return t('app.window.noSecondWindow');
    if (!workspace || !host?.has(session)) return t('app.profiles.noSuchCharacter');
    const main = platform.mainWindowId();
    if (main === null) return t('app.window.noMainWindow');
    const from = workspace.windowOf(session);
    workspace.move(session, main);
    workspace.save();
    publishRosters();
    // A window with nothing left in it is a frame around nothing.
    if (from !== null && from !== main && summariesFor(from).length === 0) {
      platform.windows.close(from);
    }
    platform.windows.focus(main);
    return null;
  });

  // An away tab clicked in the main window: the character's own window comes forward.
  handle(Invoke.raiseWindowOf, (_caller, session: SessionId) => {
    if (platform.windows === null) return t('app.window.noSecondWindow');
    if (!workspace || !host?.has(session)) return t('app.profiles.noSuchCharacter');
    const at = workspace.windowOf(session) ?? platform.mainWindowId();
    if (at === null) return t('app.window.noMainWindow');
    platform.windows.focus(at);
    return null;
  });
  handle(Invoke.listProfiles, () => profileSummaries());

  handle(Invoke.loadProfile, (_caller, id: SessionId) => {
    if (!profileFor(id)) return;
    unloaded.delete(id);
    host?.ensure(id);
    publishRosters();
  });

  /*
   * Closing a character's tab. Refuses while it is holding a socket unless the
   * caller has already asked the player: a tab closed by a stray click must not
   * be able to drop a character in a dangerous room.
   */
  handle(Invoke.unloadProfile, (_caller, id: SessionId, force?: boolean) => {
    const slot = host?.get(id);
    if (!slot) return null;

    if (!force && !DORMANT_PHASES.has(slot.manager.state.phase)) {
      return t('app.profiles.stillConnected', { name: nameOfCharacter(id) });
    }

    unloaded.add(id);
    host?.remove(id);
    publishRosters();
    return null;
  });

  /*
   * Attaching registers the window and fixes what the page covers in one
   * synchronous step, so nothing can arrive between the two and be lost; only
   * older segments are read after it (`Backscroll.page`). The renderer holds
   * live chunks until this resolves and writes them after the replay —
   * otherwise the catch-up would land on top of output newer than it.
   * Everything else is read after the page; see `session/attach.ts`.
   */
  handle(Invoke.attach, (caller, session: SessionId): Promise<AttachSnapshot> =>
    attachSnapshot(
      {
        // Never creates a session: a window attaching to an id nobody defines
        // gets an empty view rather than a character conjured from a stale tab.
        find: (id) => host?.get(id),
        register: (id) => windows.attach(caller.windowId, id),
        shops: (id) => [...(shopsFor(id)?.all ?? [])],
        // The Talk card's history; asked only for a session that exists.
        talk: (id) => talkFor(id).backlog(),
        bossDue: (id) => bossWatch.last(id),
        bosses: (id) => bossRecords.rows(id)
      },
      session,
      // A short scroll up, drawn at once; the copy of the backscroll reads further (todo 120).
      tuning().view.consoleLiveLines
    )
  );

  // A number off the wire: anything but a count of lines is answered with nothing.
  handle(
    Invoke.backscrollPage,
    (_caller, session: SessionId, lines: unknown): Promise<BackscrollPage> => {
      const slot = host?.get(session);
      if (!slot || typeof lines !== 'number' || !Number.isFinite(lines)) {
        return Promise.resolve(NO_BACKSCROLL);
      }
      return slot.backscroll.latest(lines).then((page) => slot.marks.pageOf(page));
    }
  );

  // Asked only of a session that exists, like the attach's talk; main chooses the page's size.
  handle(Invoke.talkPage, (_caller, session: SessionId, before: unknown): Promise<TalkPage> => {
    if (!host?.get(session) || typeof before !== 'number') return Promise.resolve(NO_TALK_PAGE);
    return talkFor(session).page(before);
  });

  handle(Invoke.detach, (caller, session: SessionId) => {
    windows.detach(caller.windowId, session);
  });

  // ----------------------------------------------------------------- app level

  handle(Invoke.getConfig, () => forWindow(config?.snapshot ?? fallbackSnapshot()));
  handle(Invoke.getInternal, () => internal?.config ?? DEFAULT_INTERNAL);

  /*
   * Revealing a path.
   *
   * On the desktop the host opens the operating system's file manager and
   * the answer is `opened`. A host that cannot — a browser tab has no file
   * manager on the machine the files are on — answers `listed` with the
   * path, and the window shows it in a listing of its own (`browseHome`).
   * Said in the answer rather than inferred from the host kind, so the
   * window acts on what happened.
   */
  const reveal = async (target: string, kind: 'file' | 'directory'): Promise<Revealed> =>
    (await platform.reveal(target, kind)) ? { how: 'opened' } : { how: 'listed', path: target };

  handle(Invoke.revealConfig, (): Promise<Revealed> =>
    reveal(config?.path ?? home.options, 'file')
  );
  handle(Invoke.revealProfiles, (): Promise<Revealed> => {
    profiles?.ensureDirectory();
    return reveal(home.profilesDir, 'directory');
  });
  handle(Invoke.revealServers, (): Promise<Revealed> => reveal(home.serversDir, 'directory'));

  /*
   * A directory under the home, for the window that cannot open one. Names
   * and sizes, never contents — the reasoning is in `app/browse.ts`, and the
   * confinement to the home root is enforced there on the resolved path.
   * Whether a file could be a realm is decided by the same list the desktop's
   * picker filters on, so the two answer alike.
   */
  handle(Invoke.browseHome, (_caller, target: unknown): Promise<HomeListing> =>
    listHome(
      home.root,
      typeof target === 'string' ? target : null,
      (name) => {
        const extension = path.extname(name).slice(1).toLowerCase();
        return (REALM_EXTENSIONS as readonly string[]).includes(extension);
      },
      {
        outside: () => t('app.home.outside'),
        unreadable: (at, message) => t('app.home.unreadable', { path: at, message })
      }
    )
  );

  /*
   * Every world query is addressed, for the same reason every push is: with a
   * realm per character, an unaddressed one would answer from whichever realm
   * happened to be the client's. A destination searched on one character's
   * realm and walked on another's is a route to a room that does not exist.
   */
  handle(Invoke.mobNames, (_caller, session: SessionId) => {
    const world = worldFor(session);
    return world ? world.mobNames() : [];
  });

  handleRoomSearch({
    transport: platform.transport,
    realm: (id) => {
      const world = worldFor(id);
      return world === undefined ? undefined : { world, nicknames: nicknamesOf(world) };
    },
    recent: (id, limit) => destinationsFor(id).latest(limit),
    session: (id) => host?.get(id)?.manager
  });
  handle(Invoke.worldInfo, (_caller, session: SessionId) => {
    const world = worldFor(session);
    return { rooms: world?.size ?? 0, source: world?.info.source ?? 'none' };
  });
  /*
   * The realm page's world (todo 80), read off an open session on the address
   * and never loaded for the asking: converting a database takes seconds, and
   * only a session being built may pay that (`RealmLibrary.load`).
   */
  handle(Invoke.realmWorld, (_caller, hostName: unknown, port: unknown): RealmWorld | null => {
    if (typeof hostName !== 'string' || typeof port !== 'number' || host === null) return null;
    const address = realmAddress({ host: hostName, port });
    const id = host.ids.find((each) => {
      const profile = profileFor(each);
      return profile !== undefined && realmAddress(profile.target) === address;
    });
    const world = id === undefined ? undefined : worldFor(id);
    if (id === undefined || world === undefined) return null;
    const { source, build, family } = world.info;
    return { source, build, family, server: host.get(id)?.manager.family ?? null };
  });
  handle(Invoke.questBook, (_caller, session: SessionId) => {
    // A realm with no world loaded, and one converted before quests were
    // indexed, both answer with none — which the card says out loud.
    return worldFor(session)?.quests() ?? [];
  });
  handle(Invoke.questReach, (_caller, session: SessionId, marks: unknown) => {
    const manager = host?.get(session)?.manager;
    const world = worldFor(session);
    if (!manager || !world || lapPlanner === null) return null;
    // Parsed like the plan's mark: a rank the player said, per quest id, and
    // nothing else reaches the routes it pays for. Planned on the route
    // worker: on main, one reach held every socket for 37 s (2026-11-06 UTC).
    return manager.questDesk.reach(
      asQuestMarks(marks),
      planningReach(lapPlanner, realms?.fileOf(world) ?? null, world, (asked) =>
        manager.lap.lapFight(asked)
      )
    );
  });
  handle(Invoke.gearChoices, (_caller, session: SessionId) => {
    return host?.get(session)?.manager?.gearDesk.choices() ?? null;
  });
  handle(Invoke.gearBlessItems, (_caller, session: SessionId) => {
    return host?.get(session)?.manager?.gearDesk.blessItems() ?? null;
  });
  handle(Invoke.gearScrolls, (_caller, session: SessionId) => {
    return host?.get(session)?.manager?.gearDesk.scrolls() ?? null;
  });
  handle(Invoke.chosenWords, (_caller, session: SessionId) => {
    const manager = host?.get(session)?.manager;
    // Out of the realm the sheet is unread, and the field says what blank does instead.
    if (!manager || manager.character.phase !== 'in-game') return null;
    return manager.fightWords.untyped();
  });
  handle(Invoke.gearPlan, (_caller, session: SessionId, picks: unknown) => {
    // Parsed at the boundary: the plan is a sweep per counter and an A* per leg.
    const parsed = asGearPicks(picks);
    if (parsed === null) return null;
    return host?.get(session)?.manager?.gearDesk.plan(parsed) ?? null;
  });
  handle(Invoke.gearTrip, (_caller, session: SessionId, picks: unknown, run: unknown) => {
    const parsed = asGearPicks(picks);
    if (parsed === null) return t('automation.gearTrip.refusalUnreadable');
    const manager = host?.get(session)?.manager;
    if (manager === undefined || manager === null)
      return t('automation.hostTrip.refusalNotInRealm');
    return manager.gearDesk.go(parsed, run === true);
  });
  handle(Invoke.gearStop, (_caller, session: SessionId) => {
    host?.get(session)?.manager?.gearDesk.stop();
  });
  handle(
    Invoke.localMap,
    async (_caller, session: SessionId, map: number, room: number, asked: unknown) => {
      const world = worldFor(session);
      const ask = asMapAsk(asked, tuning().view.mapHeldWindows);
      if (!world || world.size === 0 || ask === null) return NO_PIECE;
      const placed = mapPlacements.of(world, roomId(map, room), ask);
      if (placed === null) return NO_PIECE;
      // Each boss's last kill off this character's fight log; MegaMUD's area names.
      const kills = killsFrom(fightLogs.get(session), world);
      const area = (id: RoomId): string | null => nicknamesOf(world).nameOf(id)?.area ?? null;
      const notes = await pieceNotes(world, placed, ask, kills, area);
      return pieceOf(world, placed, ask, lairLevelOf(session), notes);
    }
  );
  handle(Invoke.gameMap, (_caller, session: SessionId, ask: unknown) => {
    const world = worldFor(session);
    const parsed = asGameMapAsk(ask);
    if (!world || world.size === 0 || parsed === null) return EMPTY_GAME_MAP;
    const room = host?.get(session)?.manager.character.room;
    const here =
      room === undefined || room.map === null || room.number === null
        ? null
        : roomId(room.map, room.number);
    return gameMapsFor(world).window(parsed, lairLevelOf(session), here);
  });
  /*
   * Where this character may go and level. Addressed, and answered from the
   * realm's own shop rows rather than from a room name — see `trainersTaking`.
   * No session is an empty list, which is what the picker draws as *nowhere
   * the realm says will take you*.
   */
  handle(Invoke.trainers, (_caller, session: SessionId) => {
    return host?.get(session)?.manager?.places.trainers() ?? [];
  });
  /*
   * The palette's *Nearest* rows (todo 70): every place of a kind this
   * character can use, nearest first. A kind main does not know is no places.
   */
  handle(Invoke.nearestPlaces, (_caller, session: SessionId, kind: unknown) => {
    const known = asPlaceKind(kind);
    return known === null ? [] : (host?.get(session)?.manager?.places.ofKind(known) ?? []);
  });
  /* Every bank counter this realm places, for the settings picker (todo 00). */
  handle(Invoke.banks, (_caller, session: SessionId) => worldFor(session)?.banks() ?? []);
  handle(
    Invoke.supplyCounters,
    (_caller, session: SessionId) => host?.get(session)?.manager?.supplies.counters() ?? {}
  );
  /*
   * The items the realm says would serve each condition a potion rule can
   * name. A property of the realm rather than the character, so one call
   * answers every row the settings screen draws.
   */
  handle(Invoke.itemsServing, (_caller, session: SessionId) => {
    const world = worldFor(session);
    if (!world) return {};
    return {
      hp: world.itemsServing('hp').map((item) => item.name),
      poisoned: world.itemsServing('poisoned').map((item) => item.name),
      blind: world.itemsServing('blind').map((item) => item.name),
      diseased: world.itemsServing('diseased').map((item) => item.name),
      held: world.itemsServing('held').map((item) => item.name)
    };
  });
  /*
   * And the realm's own half of the same list (todo 02): where it says a
   * spell stops a room's effect and an item's use casts that spell. A
   * property of the realm like the line above, so one call answers the
   * section.
   */
  handle(Invoke.wards, (_caller, session: SessionId) => worldFor(session)?.wards() ?? []);
  /* What this character's listed inventory holds that can bless when used. */
  handle(Invoke.invokeChoices, (_caller, session: SessionId) => {
    const world = worldFor(session);
    const manager = host?.get(session)?.manager;
    const inventory = manager?.character.inventory;
    if (!world || manager === undefined || inventory === undefined || inventory.listedAt === null)
      return null;
    return invokeChoices(inventory.items, world, (item) => manager.charges.usesLeft(item));
  });
  handleGearSets(platform.transport, (id) => host?.get(id)?.manager, configFor, worldFor);
  handle(Invoke.blessingChoice, (_caller, session: SessionId) => {
    return host?.get(session)?.manager.blessingChoice.view() ?? null;
  });
  handle(Invoke.roomBrief, (_caller, session: SessionId, map: number, room: number) => {
    const world = worldFor(session);
    // A realm with no world loaded knows nothing about any room, which is the
    // same answer as a room it does not hold: the panel says so either way.
    if (!world || world.size === 0) return null;
    /*
     * The family the *wire* stated, not the realm file's: it decides the
     * lair's respawn clock alone, and on the shipped configuration the two
     * legitimately differ (a Paradigm-built world file against a GreaterMUD
     * default realm). The same reading `CharacterTracker` resolves the Room
     * card's own `LAIR` face with, so the panel and the card cannot answer two
     * clocks for one room. See `WorldGraph.lair`.
     */
    const manager = host?.get(session)?.manager;
    const family = manager?.family ?? null;
    return roomBrief(world, roomId(map, room), family, manager?.level ?? null);
  });

  /*
   * The four world queries that used to live here — `shopHere`, `lairHere`,
   * `answersHere` and `itemsKnown` — are gone (2026-09-02).
   *
   * Every one of them answered a question main had already answered: the shop,
   * the lair, the room's script and what the realm knows about an item are all
   * settled the moment the room resolves or the pack listing is parsed, and
   * `CharacterTracker` attaches them to the entities it publishes. They
   * crossed the wire on demand only because the room was a bag of strings and
   * the pack was a list of names when they were added — and the cost was four
   * React effects that each ran *after* the card had drawn once without the
   * answer, each with its own stale-value hazard when a character switched.
   */

  /**
   * Who this character is, as the realm numbers races and classes.
   *
   * The stat sheet prints the realm's own words (`Race: Halfling`,
   * `Class: Mystic`) and an item's restrictions are row ids, so the join
   * happens here, where both tables are. Null throughout until a sheet has
   * printed — and null is *unknown*, which the equip check never refuses on.
   */
  handle(Invoke.wearer, (_caller, session: SessionId): Wearer => wearerIn(session));

  /*
   * A slot's quick view: the realm's items for the slot a clicked word names,
   * checked against this character and ranked by how it swings. See `slotGear`,
   * and `weaponSwings` for the weapon hand's figures by attack.
   */
  handle(Invoke.slotGear, async (_caller, session: SessionId, slot: unknown) => {
    const world = worldFor(session);
    const manager = host?.get(session)?.manager;
    if (!world || !manager || typeof slot !== 'string') return null;
    const worn = wornOfWord(slot);
    if (worn === null) return null;
    const { combat, magery, crits, rounds, family, verb } = manager.realmClass;
    const gear = slotGear(worn, world, {
      wearer: wearerIn(session),
      sheet: prowessSheetOf(manager.character, { combat, magery, crits, rounds }),
      family,
      attack: verb,
      weighing: weighingOf({ magery }, configFor(session).automation)
    });
    const played = worn === WEAPON_WORN ? await hunting?.played(session) : null;
    const ids = gear.rows.map((row) => row.id);
    return { ...gear, swings: played ? weaponSwings(played, ids) : null };
  });

  /**
   * Everything the realm knows about a name — monster, item or spell.
   *
   * The Reference card's query, and the one behind every "what is this thing"
   * click on a card. One handler across the three indexes because the caller
   * has a *name* and should not need to know which table answers it.
   */
  handle(Invoke.lookup, async (_caller, session: SessionId, query: unknown) => {
    const world = worldFor(session);
    if (!world) return NO_LOOKUP;
    /*
     * Asked from where the reader is standing, which is what tells two of the
     * realm's rows apart under one name: the Gnoll Tent's own lair names row
     * 224 and the nearest room row 2204 spawns in is on another map, so the
     * card answers `100 hp` rather than the fold's `100–830`. A session whose
     * character has not placed itself yet passes null and gets the fold.
     */
    const here = host?.get(session)?.manager.character.room;
    const at =
      !here || here.map === null || here.number === null ? null : roomId(here.map, here.number);
    const looked = world.lookup(typeof query === 'string' ? query.slice(0, 128) : '', 12, at);
    // And the quest step each word a monster answers to moves (todo 01).
    const quests = world.quests();
    const found = { ...looked, mobs: looked.mobs.map((mob) => withAskQuests(mob, quests)) };
    // And what this character's realm has learned about each monster named,
    // beside the realm's figure. Only where fighting has taught something.
    const lore = loreFor(session);
    const learned: Record<string, MobLoreEntry> = {};
    for (const mob of found.mobs) {
      const entry = lore.learnedFor(mob.name);
      if (entry !== null) learned[mob.name] = entry;
    }
    // One read of the record for every monster named, resolved through the
    // realm table the way the lore is, so a rat king's fights stay its own.
    const fights = Object.fromEntries(
      (await fightLogs.get(session)?.summaries(
        found.mobs.map((mob) => mob.name),
        mobResolver(world)
      )) ?? []
    ) as Record<string, FightSummary>;
    /*
     * Where every shop that sells one of these items is.
     *
     * Resolved here so that reading `Sold by` and walking to one of them is
     * one round trip rather than two: the card would otherwise need a channel
     * of its own, asked per click, for a join the realm file can already make.
     * A shop the realm places in no room contributes no key, which is what
     * leaves its name plain text on the card rather than a control that goes
     * nowhere.
     */
    const shopPlaces: Record<string, ShopPlace> = {};
    for (const shop of shopsNamedIn(found)) {
      const key = shop.trim().toLowerCase();
      if (key.length === 0 || key in shopPlaces) continue;
      const place = world.shopPlace(shop);
      if (place !== undefined) shopPlaces[key] = place;
    }
    /*
     * And where the realm puts each monster named.
     *
     * Same join, made in the same place and for the same reason as the shops
     * above: *what is this thing* and *where do I find one* are one question
     * asked twice, and the answer to the second was in the room table with no
     * door to it. Keyed by the monster's own name, as `learned` and `verdicts`
     * are, so the card reads all four off one answer.
     */
    const mobPlaces: Record<string, MobPlaces> = {};
    for (const mob of found.mobs) {
      const places = world.mobPlaces(mob);
      if (places !== undefined) mobPlaces[mob.name] = places;
    }
    /*
     * And *can I fight this?* — each monster named, weighed against the
     * character as it stands at this moment, by the session's own arithmetic
     * so the card reads exactly what auto-combat ranks on. A session with no
     * manager (a stale id) has no character to weigh against and gets none.
     */
    const verdicts =
      host?.get(session)?.manager.appraisal.appraise(found.mobs.map((mob) => mob.name)) ?? {};
    // And the character's own row where it says one does not attack first,
    // for the card to show beside the realm's temper (todo 818).
    const rules = configFor(session).automation.combat.mobRules;
    const rowPeace: Record<string, RowPeace> = {};
    for (const mob of found.mobs) {
      const peace = rowPeaceFor(rules, mob.name);
      if (peace !== null) rowPeace[mob.name] = peace;
    }
    // And how rare each item named is, from the realm's supply (todo 13).
    const book = found.items.length > 0 ? rarityBook(world) : null;
    const rarity: Record<number, ItemRarity> = {};
    for (const item of found.items) if (book !== null) rarity[item.id] = book.of(item.id);
    // And where this client has seen each one, and on whom, from the realm's own records.
    const sightings = itemSightings(
      found.items,
      {
        floor: floorFor(session)?.all ?? [],
        shelves: shopsFor(session)?.all ?? [],
        finds: findsFor(session)?.all ?? []
      },
      host?.get(session)?.manager.players ?? {},
      world
    );
    // And each one this character can wear, beside what it wears in the slot.
    const gear = host?.get(session)?.manager?.gearDesk.reads;
    const beside: Record<number, WornBeside> = {};
    // And what stops it using each one it cannot.
    const blocked: Record<number, EquipBlock> = {};
    for (const item of found.items) {
      const weighed = gear?.beside(item) ?? null;
      if (weighed !== null) beside[item.id] = weighed;
      const block = gear?.blocked(item) ?? null;
      if (block !== null) blocked[item.id] = block;
    }
    return {
      ...found,
      ...(Object.keys(learned).length > 0 ? { learned } : {}),
      ...(Object.keys(fights).length > 0 ? { fights } : {}),
      ...(Object.keys(shopPlaces).length > 0 ? { shopPlaces } : {}),
      ...(Object.keys(mobPlaces).length > 0 ? { mobPlaces } : {}),
      ...(Object.keys(verdicts).length > 0 ? { verdicts } : {}),
      ...(Object.keys(rowPeace).length > 0 ? { rowPeace } : {}),
      ...(Object.keys(rarity).length > 0 ? { rarity } : {}),
      ...sightings,
      ...(Object.keys(beside).length > 0 ? { beside } : {}),
      ...(Object.keys(blocked).length > 0 ? { blocked } : {})
    };
  });

  /*
   * Parsed, not trusted: the payload names a record to delete from a file the
   * player owns, so a malformed one is refused rather than matched loosely.
   */
  /*
   * A command asked for from a card, sent through the arbiter like every
   * automated command — which is what makes it quiet when `internal.yaml`
   * says so. Parsed to one line of printable text, because this is a window
   * handing main a string that becomes bytes on a socket; a refusal is said.
   */
  handle(Invoke.ask, (_caller, session: SessionId, command: unknown) => {
    const line = asCardCommand(command, tuning().queue.cardCommandMaxChars);
    if (line === null) {
      notice(t('session.probe.refused', { max: tuning().queue.cardCommandMaxChars }), session);
      return false;
    }
    return host?.get(session)?.manager.ask(line) ?? false;
  });

  /*
   * The Room card's locate (todo 811). Nothing crosses but the session: main
   * chooses the realm's word, and a realm with none refuses out loud.
   */
  handle(
    Invoke.locate,
    (_caller, session: SessionId) => host?.get(session)?.manager.locating.ask() ?? false
  );

  /*
   * A gear button: the kit back on, all of it on, all of it off, or one item.
   *
   * **Decided here, not in the renderer**, for the reason `actions.ts` gives
   * about the buttons beside a room's name: the pack, the remembered loadout
   * and the realm's own word on what can be worn all live in main, and a
   * renderer deciding this would be a second reading of all three. What
   * crosses the wire is an action from a closed list and, for one item, a name
   * — and the name is resolved against the pack before it becomes a command,
   * so a stale card cannot make this send `wear` at something that is not
   * there. An unrecognised command on this server is said out loud in the room.
   *
   * The plans are pure and in `shared/gear.ts`, which is what lets the card
   * offer only the buttons that would do something.
   *
   * Each command goes through `ask` — the arbiter, `probe` band, coalesced by
   * its own text — so a bulk action is paced exactly as everything else
   * automated is and never displaces an attack or an escape. Bounded by
   * `tuning.spending.maxGear`, and the cap is said out loud rather than silently applied.
   */
  handle(Invoke.gear, (_caller, session: SessionId, action: unknown, item: unknown): number => {
    if (typeof action !== 'string' || !(GEAR_ACTIONS as readonly string[]).includes(action)) {
      return 0;
    }
    const manager = host?.get(session)?.manager;
    if (!manager) return 0;
    const state = manager.character;
    const items = state.inventory.items;
    const asked = action as GearAction;
    if (asked === 'restore') {
      const restored = restoreKit(state, (command) => manager.ask(command));
      for (const message of restored.notices) announce('gear', message, 'warn', session);
      return restored.sent;
    }

    const plan = ((): GearPlan => {
      switch (asked) {
        case 'equip-all':
          return equipAllPlan(
            items,
            (name) => wearableIn(session, name),
            tuning().spending.maxGear
          );
        case 'drop-all':
          return dropAllPlan(items, tuning().spending.maxGear);
        /*
         * One item, on or off, and the pack is what says which row.
         *
         * `nameAnswersTo` is the server's own rule for a typed name, so the
         * card may send what it drew and this still finds the row — and the
         * *listing's* spelling is what goes out, never the renderer's string.
         *
         * The row it finds is one the action can actually act on, which
         * matters because a pack holds two of a name as often as one: with a
         * ring on a finger and its twin in the pack, taking the first match
         * would have *Take off* find the spare and *Put on* find the worn
         * one, and both buttons would silently do nothing. A name held only
         * in the wrong state is therefore already done rather than missing —
         * and a name the pack does not hold at all is said out loud, because
         * after a death the difference between "already off" and "gone" is
         * the half the player needs.
         */
        case 'equip':
        case 'remove': {
          if (typeof item !== 'string') return NO_GEAR_PLAN;
          const wanted = asked === 'equip';
          const matching = items.filter((carried) => nameAnswersTo(carried.name, item));
          if (matching.length === 0) return { ...NO_GEAR_PLAN, missing: [item] };
          const held = matching.find((carried) => carried.equipped !== wanted);
          if (!held) return NO_GEAR_PLAN;
          return wanted
            ? equipOnePlan(held.name, items)
            : { ...NO_GEAR_PLAN, commands: [unequip(held.name)] };
        }
      }
    })();

    for (const command of plan.commands) manager.ask(command);
    for (const message of planNotices(plan)) announce('gear', message, 'warn', session);
    return plan.commands.length;
  });

  /*
   * A button beside a room's name that main runs: `Deposit All`.
   *
   * Nothing crosses but the name of the action, checked against the closed
   * list — `gear:act`'s rule, and here it carries more weight than usual,
   * because the whole reason this is not a list of commands is that the
   * figure a deposit names is not knowable until the `i` it sends has been
   * answered. `SessionManager.depositAll` owns the wait; see `AutoDeposit`.
   *
   * A refusal — nothing to bank, or a button pressed from the backscroll
   * beside a room the character left — reports itself as a notice, so `false`
   * here is never silent.
   */
  handle(Invoke.terminalAct, (_caller, session: SessionId, action: unknown): boolean => {
    if (typeof action !== 'string' || !(TERMINAL_ACTIONS as readonly string[]).includes(action)) {
      return false;
    }
    const manager = host?.get(session)?.manager;
    if (!manager) return false;
    switch (action as TerminalActionName) {
      case 'deposit-all':
        return manager.depositAll();
    }
  });

  /*
   * A question at another player, from the palette. Parsed, for the same
   * reason `ask` is: a name is a word the realm accepts as one, and the
   * command is one of the closed list — anything else is refused rather than
   * turned into bytes on the socket.
   */
  handle(Invoke.askRemote, (_caller, session: SessionId, who: unknown, name: unknown) => {
    if (typeof who !== 'string' || !/^[A-Za-z][A-Za-z'-]{0,30}$/.test(who)) return false;
    if (typeof name !== 'string' || !(REMOTE_NAMES as readonly string[]).includes(name)) {
      return false;
    }
    return host?.get(session)?.manager.askRemote(who, name as RemoteName) ?? false;
  });

  handle(Invoke.names, (_caller, session: SessionId) => {
    return (
      worldFor(session)?.names() ?? {
        items: [],
        mobs: [],
        spells: [],
        races: [],
        classes: [],
        rooms: []
      }
    );
  });

  handle(Invoke.forget, (_caller, session: SessionId, discovery: unknown) => {
    if (typeof discovery !== 'object' || discovery === null) return false;
    const { from, command } = discovery as Record<string, unknown>;
    if (typeof from !== 'string' || typeof command !== 'string') return false;
    return host?.get(session)?.manager.forget({ from, command }) ?? false;
  });

  handle(Invoke.forgetCharacter, (_caller, session: SessionId) => {
    return host?.get(session)?.manager.forgetCharacter() ?? false;
  });

  // Parsed: a payload that is not one of the three answers dials nothing.
  handle(Invoke.answerLowLives, async (_caller, session: SessionId, answer: unknown) => {
    const parsed = asLowLivesAnswer(answer);
    return parsed !== null && host !== null ? host.answerLowLives(session, parsed) : false;
  });

  handle(Invoke.resetStats, (_caller, session: SessionId) => {
    host?.get(session)?.manager.statsBaseline.rebase();
  });

  // Parsed, not checked, like every payload that reaches a file on disk.
  handle(Invoke.forgetFind, (_caller, session: SessionId, find: unknown) => {
    if (typeof find !== 'object' || find === null) return false;
    const { room, name } = find as Record<string, unknown>;
    if (typeof room !== 'string' || typeof name !== 'string') return false;
    return host?.get(session)?.manager.forgetFind({ room, name }) ?? false;
  });

  /*
   * Writing settings back.
   *
   * Every payload is *parsed* rather than checked — `asProfileDraft`,
   * `asProfileId`, `asServerDraft` return the typed value or null — because
   * these are the payloads that become files on disk holding credentials. A
   * malformed one is a character dialling somewhere nobody chose, which is the
   * exact failure a profile with no server is refused for.
   *
   * Each resolves to *why it refused*, or null. Nothing here throws at the
   * renderer: a settings screen that takes the process down takes every
   * character's socket with it.
   */
  /*
   * What the settings screen's spell pickers offer. The character's own book
   * — the live record when a session holds one on the same realm (the disk
   * copy lags it by a deferred write), the file otherwise — and the cure
   * gates computed over it against that character's realm. The Global page
   * gets the shipped realm's castable spells: it is the starting point a new
   * character copies, and there is no character whose book could narrow it.
   */
  const settingsSpells: NonNullable<SettingsEditorOptions['spells']> = {
    forProfile: (id, target) => {
      const book = keptOf.from(
        id as SessionId,
        target,
        (open) => open.recallSpellbook(),
        peekSpellbook
      );
      if (book === null) return { spellbook: null, cureGates: null };
      // Asked for every character on each open, so a world not in memory reads as unknown.
      const session = id as SessionId;
      const world =
        host?.get(session)?.world ?? realms?.held(...realmAskedFor(session)) ?? undefined;
      return {
        /*
         * The listing knows what this character can cast; only the realm table
         * knows who each spell may be cast *on*, so the two are joined here.
         * A spell the realm cannot name reads as `unknown`, which every picker
         * offers rather than hides — a derivative realm must not empty the
         * field. See `spellTargeting`.
         */
        spellbook: book.map((spell) =>
          spellOptionOf(spell, world?.spellNamed(spell.name) ?? null, (id) => world?.spellById(id))
        ),
        // No realm to ask means no gates, never closed ones: unknown must
        // not disable a cure.
        cureGates:
          world === undefined
            ? null
            : cureGates(book.map((spell) => world.spellNamed(spell.name)?.abilities))
      };
    },
    /*
     * The bundled world outright, never `load('')`.
     *
     * `load` resolves **a realm's** database, and an empty one means *this
     * realm has not said which world it runs* — so it announces the automatic
     * choice, as a session walking an unconfirmed map must. The Global page
     * has no realm in the question at all: it is asking what a new character
     * would copy. Asked through `load`, opening the settings screen printed
     * "No world database is named and this realm has not yet said which it
     * runs" into every terminal, about nothing (2026-09-15).
     */
    realm: () => realms?.shippedGraph().castableSpells() ?? []
  };

  const editor = (): SettingsEditor => settingsEditor(settingsSpells);

  handle(Invoke.settingsSnapshot, () => editor().snapshot());

  /*
   * A picker for a realm database: a path typed by hand fails only after connecting. The filters
   * are `REALM_EXTENSIONS`, what `RealmSource` reads, so nothing offered is then refused.
   */
  handle(Invoke.chooseRealm, (caller) =>
    // Owned by the window that asked; a browser tab's bridge draws its own over `browseHome`.
    platform.chooseFile(caller, {
      title: t('app.dialog.chooseRealmTitle'),
      extensions: REALM_EXTENSIONS,
      extensionsLabel: t('app.dialog.realmDatabaseFilter'),
      allFilesLabel: t('app.dialog.allFilesFilter')
    })
  );

  handleCharacterTransfer({
    home,
    host: platform,
    loaded: (id) => host?.has(id) ?? false,
    // The realm and its loops before the character, so it resolves against them.
    imported: () => {
      servers?.reload();
      loops?.reload();
      profiles?.reload();
    }
  });
  handleMegamud({
    host: platform,
    settings: editor,
    profile: profileFor,
    options: () => config?.config ?? DEFAULT_CONFIG,
    record: recordAction
  });
  handleLayoutFiles({ host: platform });
  handleSelling({
    transport: platform.transport,
    sale: (id) => host?.get(id)?.manager?.hostTrips.sale
  });
  handleCardWrites({
    transport: platform.transport,
    editor,
    automation: (id) => configFor(id).automation,
    notice: pushNotice
  });
  handleQuestSteps({
    transport: platform.transport,
    desk: (id) => host?.get(id)?.manager?.questDesk
  });
  updates = startUpdates({
    transport: platform.transport,
    host: platform,
    homeRoot: home.root,
    settings: () => (config?.config ?? DEFAULT_CONFIG).updates,
    push: (state) => push(Push.update, state),
    record: (text) => recordAction('', 'update', text),
    leave: (code) => (teardown(), exitOnceItHasBeenSaid(code))
  });
  hunting = handleHunting({
    transport: platform.transport,
    session: (id) => host?.get(id)?.manager,
    ways: (id) => worldFor(id),
    laps,
    workerFile: huntWorker,
    saved: (id) => realmStoreFor(id, realmHuntPlans, HuntPlanBook, 'hunt')?.(),
    push,
    record: recordAction,
    announce
  });
  handlePortraitFiles({
    host: platform,
    picture: (id) => art?.portraits.picture(id) ?? null,
    nameOf: (id) => labelOf(id).name
  });
  handleControlChannels({ host: platform, peers: () => peers, editor });

  // A refused write, recorded here; the call itself was recorded before it ran.
  const refusal = (what: string, result: EditResult): string | null => {
    if (!result.ok) recordAction('', 'refused', `${what}: ${result.error}`);
    return result.ok ? null : result.error;
  };
  // The control API (`api:`): the same handlers a window's call reaches, over HTTP.
  controlApi = startControlApi({
    transport: platform.transport,
    settings: () => (config?.config ?? DEFAULT_CONFIG).api,
    setPassword: (password) => refusal('api password', editor().setApiPassword(password)),
    push: (status) => push(Push.api, status),
    say: (message) => console.log(message),
    client: {
      handlers,
      settings: () => config?.config ?? DEFAULT_CONFIG,
      settingsOf: (id) => profiles?.profiles.find((each) => each.id === id)?.config ?? null,
      ownFile: (id) =>
        profiles?.profiles.some((each) => each.id === id)
          ? (profiles.files.read(home.profile(id).file) ?? null)
          : null,
      writeSettings: (id, writes) =>
        refusal(`api settings ${id}`, editor().setAutomationValues(id, writes)),
      logDirectory,
      template: configTemplate,
      record: (session, text) => recordAction(session, 'api', text),
      sessionNamed
    }
  });
  const profileWrite = (
    channel: typeof Invoke.saveProfile | typeof Invoke.createProfile,
    write: (id: string, draft: ProfileDraft) => EditResult
  ): void =>
    handle(channel, (_caller: Caller, rawId: unknown, rawDraft: unknown): string | null => {
      const read = readProfileId(rawId);
      if (!read.ok) return idRefusal(read.fault);
      const draft = asProfileDraft(rawDraft);
      if (draft === null) return t('app.profiles.incompleteDraft');
      profiles?.ensureDirectory();
      return refusal(`${channel} ${read.id}`, write(read.id, draft));
    });
  profileWrite(Invoke.saveProfile, (id, draft) => editor().saveProfile(id, draft));
  profileWrite(Invoke.createProfile, (id, draft) => editor().createProfile(id, draft));

  handle(Invoke.deleteProfile, (_caller, rawId: unknown) => {
    const id = asProfileId(rawId);
    if (id === null) return t('app.profiles.noSuchCharacter');
    const result = editor().deleteProfile(id);
    return result.ok ? null : result.error;
  });

  handle(Invoke.saveServer, (_caller, previous: unknown, rawDraft: unknown) => {
    const draft = asServerDraft(rawDraft);
    if (draft === null) return t('app.servers.invalidDraft');
    const result = editor().saveServer(typeof previous === 'string' ? previous : null, draft);
    return result.ok ? null : result.error;
  });

  handle(Invoke.saveGlobal, (_caller, rawDraft: unknown) => {
    const draft = asGlobalDraft(rawDraft);
    if (draft === null) return t('app.settings.invalidGlobalDraft');
    return refusal(Invoke.saveGlobal, editor().saveGlobal(draft));
  });

  /*
   * One player's whole grant, from the Player flyout. Validated here rather
   * than trusted: a renderer payload is a value from outside like any other,
   * and the remotes in it are a closed union of fifty-seven.
   */
  handle(Invoke.setRemoteGrant, (_caller, session: unknown, name: unknown, grant: unknown) => {
    if (typeof session !== 'string' || typeof name !== 'string') {
      return t('app.profiles.noSuchCharacter');
    }
    const parsed = asGrant(grant);
    if (parsed === null) return t('app.remotes.invalidName');
    const result = editor().setRemoteGrant(session, name, parsed);
    return result.ok ? null : result.error;
  });

  // The monster lists, read and written one monster at a time.
  handleMonsterRules({
    transport: platform.transport,
    realmOf: (session) => profileFor(session)?.serverName,
    editor,
    sources: {
      megamud: () => megamudMonsters().all(),
      global: () => config?.config.automation.combat.mobRules ?? [],
      realm: (name) => servers?.named(name)?.server.mobRules ?? []
    },
    record: recordAction
  });

  /* What anybody in this character's gang may ask for, from the Gang card. */
  handle(Invoke.setGangRemotes, (_caller, session: unknown, remotes: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    const parsed = asRemoteNames(remotes);
    if (parsed === null) return t('app.remotes.invalidName');
    const result = editor().setGangRemotes(session, parsed);
    return result.ok ? null : result.error;
  });

  /* Whether the gang's own channel is answered on at all. Same card. */
  handle(Invoke.setRemoteGangpath, (_caller, session: unknown, on: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    const result = editor().setRemoteGangpath(session, on === true);
    return result.ok ? null : result.error;
  });

  /* This character's supplies list, from the Self card or the item panel. */
  handle(Invoke.setSupplies, (_caller, session: unknown, items: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    const parsed = asSupplyItems(items);
    if (parsed === null) return t('app.supplies.invalidList');
    const result = editor().setSupplies(session, parsed);
    return result.ok ? null : result.error;
  });

  /* This character's stash list, from the loop builder's Items to stash. */
  handle(Invoke.setStash, (_caller, session: unknown, stash: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    if (typeof stash !== 'object' || stash === null) return t('app.stash.invalidList');
    const result = editor().setStash(session, normalizeStash(stash));
    return result.ok ? null : result.error;
  });

  /*
   * One automation switch, from the toolbar. The profile store's change
   * reconfigures the session and pushes the rosters the toolbar draws from,
   * in the same turn as the press (todo 137).
   */
  handle(Invoke.setAutomationSwitch, (_caller, session: unknown, name: unknown, on: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    // Parsed rather than checked: this crossed the wire, and a path built
    // from an unvalidated name is a write into somebody's YAML at a key
    // nothing reads.
    const parsed = asAutomationSwitch(name);
    if (parsed === null) return t('app.automation.unknownSwitch');
    return setSwitch(session, parsed, on === true);
  });
  // A HUD threshold, from the game view's Run and Rest steppers, the same way.
  handle(Invoke.setThreshold, (_caller, session: unknown, which: unknown, value: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    const parsed = asHudThreshold(which);
    if (parsed === null || typeof value !== 'number' || !Number.isFinite(value))
      return t('app.automation.unknownThreshold');
    const share = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
    const result = editor().setAutomationValues(session, [[[...HUD_THRESHOLDS[parsed]], share]]);
    return result.ok ? null : result.error;
  });
  handleSaneDefaults({ host: platform, defaults: saneDefaults });

  /*
   * One loop into one scope, from the Loops modal.
   *
   * Parsed rather than trusted: this payload becomes a file in the user's own
   * tree, and `asLoop` is the same parser the options file goes through, so a
   * loop filed from the modal and one typed by hand cannot mean different
   * things. The scope is a closed union and is checked against its own list
   * rather than interpolated into a path — the failure a wire-built path
   * causes here is a write into somebody's YAML at a key nothing reads.
   */
  handle(Invoke.addLoop, (_caller, scope: unknown, owner: unknown, loop: unknown) => {
    if (!isLoopScope(scope)) return t('app.loop.unknownScope');
    const parsed = asLoop(loop);
    if (parsed === null) return t('app.loop.invalidLoop');
    const result = editor().addLoop(
      scope,
      typeof owner === 'string' && owner.trim().length > 0 ? owner.trim() : null,
      parsed
    );
    return result.ok ? null : result.error;
  });

  handle(Invoke.deleteServer, (_caller, name: unknown) => {
    if (typeof name !== 'string' || name.trim().length === 0) return t('app.servers.noSuchServer');
    const result = editor().deleteServer(name.trim());
    return result.ok ? null : result.error;
  });

  handle(Invoke.revealLogs, async (): Promise<Revealed> => {
    const directory = logDirectory();
    // The directory may not exist yet if nothing has been logged; opening a
    // missing path silently does nothing, which reads as a broken menu item.
    await fs.mkdir(directory, { recursive: true }).catch(() => undefined);
    return reveal(directory, 'directory');
  });

  /*
   * The clipboard, for the terminal's copy and paste. See the channel's own
   * note for why this is here rather than `navigator.clipboard` in the window.
   *
   * The payload is checked rather than trusted, like every other one that
   * crosses this boundary — and an empty write is refused rather than
   * performed, because clearing somebody's clipboard is not what "copy
   * nothing" should mean.
   *
   * A host with no clipboard is never asked: a browser tab's bridge keeps
   * the window's own (`navigator.clipboard`), for the reason the desktop
   * does not — there the browser's chord is bound and its permission is the
   * tab's to grant. Answered honestly all the same, so a bridge that did ask
   * would learn nothing was written.
   */
  handle(Invoke.copyText, (_caller, text: unknown) => {
    if (typeof text !== 'string' || text.length === 0) return;
    if (platform.clipboard === null) {
      announce('clipboard', t('app.clipboard.none'));
      return;
    }
    platform.clipboard.write(text);
  });
  // A PNG the window drew from a picture; parsed, and bounded by `tuning.app.clipboardImageBytes`.
  handle(Invoke.copyImage, (_caller, png: unknown) => {
    const bytes = pngOfDataUrl(png, tuning().app.clipboardImageBytes);
    if (bytes === null) {
      announce('clipboard', t('app.clipboard.notAPicture'));
      return false;
    }
    if (platform.clipboard === null) {
      announce('clipboard', t('app.clipboard.none'));
      return false;
    }
    return platform.clipboard.writeImage(bytes);
  });
  handle(Invoke.pasteText, () => {
    if (platform.clipboard === null) {
      announce('clipboard', t('app.clipboard.none'));
      return '';
    }
    return platform.clipboard.read();
  });
}

/** What the form is told when a new character's File Name is refused. */
function idRefusal(fault: ProfileIdFault): string {
  switch (fault) {
    case 'missing':
      return t('app.profiles.missingId');
    case 'unsafe':
      return t('app.profiles.invalidId');
    default: {
      const never: never = fault;
      return never;
    }
  }
}

/** Used only if the store somehow failed to construct; keeps the API total. */
function fallbackSnapshot() {
  return { config: DEFAULT_CONFIG, path: '', error: null, loadedAt: 0 };
}

/** The options as a window gets them: the control API's password stays in main. */
const forWindow = (snapshot: ConfigSnapshot): ConfigSnapshot => ({
  ...snapshot,
  config: hidingApiPassword(snapshot.config)
});

/**
 * Last resort, so one bug cannot cost four characters.
 *
 * The main process holds every session's socket. Node's default for an uncaught
 * exception is to exit, and for an unhandled rejection likewise — which here
 * means a defect anywhere, in any window's IPC handler, silently disconnects
 * every character the player has in the realm. That is the largest blast radius
 * in the application and the cheapest to contain.
 *
 * Staying up is the right trade for an interactive client, but it is only
 * defensible if it is *loud*: this reports to the console and into the terminal
 * the player is looking at. It is not a catch-all that hides defects — it is
 * the thing that stops a defect taking hostages while it is being reported.
 */
function guardTheProcess(): void {
  const report = (kind: string, cause: unknown): void => {
    const detail = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    console.error(`${kind}:`, detail);
    // The kind rides in the diagnostic payload: in a packaged build this
    // notice is the only copy anybody sees, and "please report this" needs
    // the fault named, not only its message.
    notice(t('app.crash.guardNotice', { message: `${kind}: ${errorMessage(cause)}` }));
  };

  process.on('uncaughtException', (error) => report('uncaught exception', error));
  process.on('unhandledRejection', (reason) => report('unhandled rejection', reason));
}

/**
 * Builds the client on the host it is given, and opens it.
 *
 * The one entry point. `src/main/index.ts` chooses the host — the desktop by
 * default, the web server under `MUDENGINE_WEB=1` — and everything here is
 * the same on both: the same stores, the same sessions, the same handlers
 * behind the same channels. What differs is asked of `platform` at the point
 * it differs.
 */
export function startClient(
  host: Host,
  built: { simulatorWorker: string; artWorker: string; lapWorker: string; huntWorker: string }
): void {
  const relayed = relayTransport(host.transport, () => peers?.relay ?? null);
  // Outside the relay, so the handler it keeps is the recorded one and a relayed call is recorded too.
  const recorded = recordingTransport(relayed.transport, recordAction, sessionNamed, (message) =>
    announce('session', message)
  );
  handlers = relayed.handlers;
  // Every handler goes through the relay: both hosts are closures, so the proxy reaches each as itself.
  platform = new Proxy(host, {
    get: (target, key, receiver) =>
      key === 'transport' ? recorded : Reflect.get(target, key, receiver)
  });
  simulatorWorker = built.simulatorWorker;
  artWorker = built.artWorker;
  lapPlanner = new LapPlanner(built.lapWorker, (message) => announce('routes', message));
  routeReader = readPlanner(built.lapWorker, (message) => announce('routes', message));
  huntWorker = built.huntWorker;
  asked = homeRoot(process.env, host.defaultHome);
  home = homeAt(asked.root);

  /*
   * Ctrl-C in the terminal that launched the client is still an exit.
   *
   * Node's default for a signal is to terminate immediately, which takes
   * every socket down with it uncleanly — the disconnect this realm charges
   * for (docs/greatermud/combat.md) — and abandons the lore and memory writes
   * that are scheduled lazily. So a signal runs the same teardown a quit
   * does, and then ends the process through the host, which deliberately does
   * **not** ask: a confirmation nobody is looking at is a client that hangs on
   * a modal dialog, and somebody signalling the process has already decided.
   * `docker stop` is this path too.
   *
   * A second signal goes through immediately. Replacing the default handler
   * is only defensible if the thing everybody reaches for when an app will
   * not die still works.
   */
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (signalled) process.exit(1);
      signalled = true;
      console.log(`\nshutdown: ${signal}.`);
      teardown();
      exitOnceItHasBeenSaid();
    });
  }

  /*
   * Claimed before anything is built, because everything built here is
   * shared.
   *
   * The reasoning, and the measurement that produced it, are in
   * `src/main/app/instance.ts`. In short: a second client on one profile
   * makes the *first* one's storage contended — a three-second black window on
   * the next launch, which is how this was found — and then the two of them
   * write the same lore, memory and fight logs and dial the same characters.
   */
  const ownsTheProfile = host.claimInstance({
    say: (message) => console.log(message),
    leave: exitOnceItHasBeenSaid
  });
  if (!ownsTheProfile) turnedAway(home.root);

  void host.ready().then(() => {
    /*
     * A launch that bounced off the client already running is on its way
     * out; the host's `exit` waits for its own explanation to be flushed, so
     * `ready` can still resolve in between. It must not build a client on
     * the way.
     */
    if (!ownsTheProfile) return;
    // Found before anything is built, so every character's session is made with them.
    const switches = readExtensionSwitches(home.options);
    const on = (name: string): boolean =>
      'switches' in switches && extensionOn(switches.switches, name);
    void loadExtensions(path.join(home.root, 'extensions'), on)
      .catch((error: unknown) => ({
        loaded: [],
        off: [],
        problems: [t('extensions.loadingFailed', { error: errorMessage(error) })]
      }))
      .then(({ loaded, off, problems }) => {
        extensions = loaded;
        extensionsOff = off;
        build();
        for (const each of loaded) {
          announce('extensions', t('extensions.loaded', { title: each.manifest.title }), 'log');
        }
        if ('unread' in switches && off.length > 0) {
          announce('extensions', t('extensions.switchesUnread', { error: switches.unread }));
        } else {
          for (const each of off)
            announce('extensions', t('extensions.off', { title: each.title }));
        }
        for (const problem of problems) announce('extensions', problem);
      });
  });
}

/** Everything, in the order each thing's dependencies demand. Once. */
function build(): void {
  guardTheProcess();
  /*
   * The home, before anything reads from it.
   *
   * The host's own lock keeps one desktop client per profile; this keeps one
   * client per *home* across hosts, because a web client started beside a
   * desktop one lands on the same directory and neither lock would know. A
   * refusal names the holder and where the lock is, then leaves the way a
   * bounced second launch leaves — nothing built, nothing to tear down.
   */
  const claim = claimHome(home.root);
  if (!claim.held) {
    console.log(t('app.instance.homeHeld', { home: home.root, pid: claim.by, file: claim.file }));
    turnedAway(home.root);
    exitOnceItHasBeenSaid(1);
    return;
  }
  homeLock = claim.lock;
  if (claim.recovered !== null) {
    announce('home', t('app.instance.staleLock', { pid: claim.recovered }), 'log');
  }
  /*
   * Before anything reads a file: the tree may still be in the shape an older
   * build left it in, and every store below would otherwise find an empty
   * directory and quietly create a fresh configuration beside somebody's real
   * one. Said out loud, because a migration that moved a player's characters
   * and reported nothing is indistinguishable from one that lost them.
   */
  // Said before anything else, because it changes where every file below is
  // read from and written to.
  if (asked.note !== undefined) announce('home', asked.note, 'log');
  migrateHome({
    home,
    legacyOptions: legacyOptionsFiles(),
    /*
     * The shipped templates, which sit in the *same directory* a development
     * run used to keep the live files in. Without this the migration carries
     * `internal.yaml` out of the repository -- it is both the template and,
     * under the old layout, the file the client wrote to, which is the other
     * half of why that layout had to go.
     */
    keep: [configTemplate(), internalTemplate(), profileTemplate()],
    /*
     * Named rather than taken from `keep[0]`: a migration that *renames* a
     * block needs the template's current annotation for it, and a positional
     * dependency on a list about something else is how that quietly stops
     * working.
     */
    template: configTemplate(),
    // And the tuning template, for the file the player hand-edits to
    // experiment: its paragraphs are documentation too.
    internalTemplate: internalTemplate(),
    profileTemplate: profileTemplate(),
    /*
     * The shelf, for the one migration that has to recognise a loop copied off
     * it. A function, so the lazy read above stays lazy for a client with no
     * copied loop on disk -- and is warm for the picker where there is one.
     */
    loopShelf: () => loopCatalogue().all(),
    // So a realm's database file is matched to the world it loads, as `createRealms` loads it.
    worlds: { shippedDir: shippedWorldsDir(), resourcesDir: resourcesDir() },
    note: (message) => announce('home', message, 'log')
  });
  config = createConfig();
  seedShippedRealms();
  servers = createServers();
  loops = createLoops();
  publishTree();
  internal = createInternal();
  // After the tuning is read, which says how often it sweeps.
  logSweep = new LogSweep({
    keeping: () => ({
      directory: logDirectory(),
      keepDays: config?.config.logging.keepDays ?? DEFAULT_CONFIG.logging.keepDays
    }),
    notice: (message, level) => announce('logs', message, level)
  });
  logSweep.start();
  // After the tuning is read, so the split uses the player's segment size;
  // before any session, so every fight log waits for it.
  fightsSegmented = segmentFightLogs(
    home.state(CHARACTER_RECORDS.fights.dir),
    fightsPerSegment(),
    (message) => announce('home', message, 'log')
  );
  backscrollSegmented = segmentBackscrolls(
    home.state(CHARACTER_RECORDS.backscroll.dir),
    tuning().view.consolePageLines,
    (message) => announce('home', message, 'log')
  );
  // As soon as the tuning is read, so the start of the client is sampled under the player's numbers.
  recorders.recordMain();
  // The web host's V8 marks on its helper threads first (`markingDelay.ts`).
  if (platform.kind === 'web')
    console.log(`collector: ${putOffMarking(tuning().web.markingDelayMs)}.`);
  // Before any session, which asks it for every fight its odds book runs.
  simulators = new SimulatorPool(
    simulatorWorker,
    (message) => announce('simulator', message),
    () => new SlicedSimulator()
  );
  art = createArt();
  peers = createPeers();
  lore = createLore();
  playerBook = createPlayerBook();
  destinations = createDestinations();
  worldBook = createWorldBook();
  realms = createRealms();
  /*
   * Loaded before the window, and said out loud.
   *
   * In a packaged build the resources directory is somewhere else and
   * `resourcesDir()` probes candidates for it, so this line is the difference
   * between a working package and one that silently cannot say where anybody is
   * standing. Eagerly rather than on the first session for the same reason:
   * finding out at connect time is finding out too late.
   */
  realms.shippedGraph();
  unloaded.open(home.state('closed-tabs.json'));
  workspace = new Workspace({
    mainWindowId: () => platform.mainWindowId(),
    allSessions: () => host?.summaries.map((entry) => entry.id) ?? [],
    // Under the user data directory, not the options file: it is chrome state,
    // it changes constantly, and writing it into a hand-annotated YAML the user
    // edits would mean the client fighting them for it.
    file: home.state('workspace.json')
  });
  // Before the host: it asks the profile store which options each session runs
  // under, and the answer has to exist by the time the first one is created.
  profiles = createProfiles();
  host = createHost();
  syncSessions(profiles.snapshot);
  registerIpc();

  /*
   * Everything exists and every channel answers: open. The desktop makes its
   * window here (and whatever was popped out last time); the web server
   * starts listening. What a host reaches back into is the whole of this
   * object, and it is handed over rather than imported so the host cannot
   * touch a store before it is built.
   */
  platform.open({
    home,
    windows,
    extensionFile: (name, relative) => pageFile(extensions, name, relative),
    workspace: () => workspace,
    publishRosters,
    quitting,
    appIcon,
    abort,
    record: (thread, port) => recorders.record(thread, port),
    logDirectory
  });
  connectOnLaunch();
  bossWatch.start();
  // Once the window is up, so the first room search does not pay for the parse.
  setTimeout(shippedNicknames, tuning().records.nicknamesReadAfterMs).unref();
}

/**
 * Dials every character whose file says `autoConnect`, once, from `build()`.
 *
 * Not on `clientReady`: a renderer mounts more than once (StrictMode, reloads,
 * a second window), and the web server may run for hours before any tab
 * opens, so a redeployed server sat offline until someone logged in to it.
 * A window that mounts after the dial takes the terminal, the state and an open
 * low-lives question from `AttachSnapshot`; a notice said before it mounted is
 * in stdout only. Nothing is said for no characters: `syncSessions` said it.
 *
 * Nor one the client hung up for safety: its record keeps the hangup until
 * the next dial (`Travel.hangingUp`), and the notice waits in stdout and the
 * activity log. A character whose tab is closed has no session and is not dialled:
 * `host.connect` makes the session it dials, so a closed character came back
 * at every launch and the reconnect ladder kept dialling it.
 */
function connectOnLaunch(): void {
  for (const profile of profiles?.profiles ?? []) {
    if (!profile.autoConnect || !host?.has(profile.id)) continue;
    // A hangup the client chose stays until somebody presses Connect, a relaunch included.
    const hungUp = keptOf.hungUpAt(profile.id, profile.target);
    if (hungUp === null) {
      void host.connect(profile.id, profile.target);
      continue;
    }
    const said = t('session.safety.launchHungUp', { why: hungUp.why });
    recordAction(profile.id, 'refused', said);
    notice(said, profile.id);
  }
}

/**
 * A host that cannot open — a port already taken, a password file it cannot
 * read — ends the client the way a signal does: the reason on stdout, the
 * teardown run so every store is disposed and the lock released, and the
 * exit held until the reason has actually left the pipe. `process.exit` on
 * the line after `console.error` loses the one sentence that says why, and
 * skips the teardown that puts the home back the way it was found.
 */
function abort(reason: string): void {
  console.log(reason);
  teardown();
  exitOnceItHasBeenSaid(1);
}

/**
 * A teardown step that cannot take the rest of the quit down with it.
 *
 * Quitting is the one moment where every deferred write is flushed and every
 * socket is closed, and `guardTheProcess` keeps the process up on an uncaught
 * exception — which *here* means a client with no window, no way back to one
 * and a terminal that never returns. So a step that fails is reported and the
 * next one runs anyway: a lore file that will not write must not cost four
 * characters their clean disconnect.
 */
function settle(what: string, step: () => void): void {
  try {
    step();
  } catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`shutdown (${what}):`, detail);
  }
}

/** Writes out and lets go of one kind of record kept per realm. */
function closeBooks(kind: string, books: Map<string, { close(): void }>): void {
  for (const [realm, book] of books) settle(`${kind} ${realm}`, () => book.close());
  books.clear();
}

/** Flush what is deferred, close what is open. Called once, on the way out. */
function teardown(): void {
  // Said out loud, because by this point the window it would otherwise be
  // reported through is already gone: a client that stops on the way out has
  // stopped somewhere, and this is the line that says where.
  console.log('shutdown: disconnecting and flushing what is deferred…');
  settle('workspace', () => workspace?.save());
  for (const putDown of recorders.takeAll()) settle('flight recorder', putDown);
  settle('log sweep', () => logSweep?.dispose());
  settle('simulator', () => simulators?.dispose());
  settle('routes', () => lapPlanner?.dispose());
  settle('route reads', () => routeReader?.dispose());
  settle('boss clock', () => bossWatch.dispose());
  settle('hunt plans', () => hunting?.dispose());
  settle('updates', () => updates?.dispose());
  settle('control api', () => controlApi?.dispose());
  settle('internal', () => internal?.dispose());
  // Written before the sessions go: what the last fight taught is scheduled
  // lazily, and quitting is exactly when that schedule has not fired yet.
  settle('lore', () => lore?.flush());
  // And what every character saw of everybody else, for the same reason.
  settle('players', () => playerBook?.flush());
  // And where they were walking to, for the same reason again: a route started
  // in the last five seconds is on a deferred timer that quitting pre-empts.
  settle('destinations', () => destinations?.flush());
  // Same reason, same moment: a discovery made in the last two seconds of a
  // session is written on a deferred timer, and quitting is when that timer has
  // not fired.
  memories.releaseAll(settle);
  // The realm-wide half, on the same deferred timer and for the same reason.
  closeBooks('memory realm', realmMemories);
  // And what searching turned up and what each counter listed, the same way.
  closeBooks('finds', realmFinds);
  closeBooks('shops', realmShops);
  closeBooks('gear', realmGearHabits);
  closeBooks('descriptions', realmDescriptions);
  closeBooks('floor', realmFloors);
  closeBooks('bosses', realmBossBooks);
  closeBooks('hunt plans', realmHuntPlans);
  // Same reason again: a fight that ended in the last two seconds is held on a
  // timer, and quitting is when that timer has not fired.
  for (const [id, log] of fightLogs) settle(`fights ${id}`, () => log.dispose());
  fightLogs.clear();
  for (const [id, log] of harmLogs) settle(`harm ${id}`, () => log.dispose());
  harmLogs.clear();
  // And the conversation: a line said in the last two seconds is on the same
  // kind of deferred timer.
  for (const [id, log] of talkLogs) settle(`talk ${id}`, () => log.dispose());
  talkLogs.clear();
  // And once more for the character's own record: a `bank` answered or a helm
  // put on in the last two seconds is on the same kind of deferred timer.
  belongings.releaseAll(settle);
  // And the loops started by name, on the same deferred timer.
  for (const [id, history] of loopHistories) settle(`recent loops ${id}`, () => history.close());
  loopHistories.clear();
  // And what was learned of the way in, written at the menu on the same timer.
  for (const [id, file] of learnedLogins) settle(`learned login ${id}`, () => file.close());
  learnedLogins.clear();
  settle('peers', () => {
    peers?.dispose();
    peers = null;
  });
  settle('sessions', () => {
    host?.disposeAll();
    host = null;
  });
  settle('profiles', () => {
    profiles?.dispose();
    profiles = null;
  });
  settle('options', () => {
    config?.dispose();
    config = null;
  });
  // Last, after the sessions have gone: what the teardown said on its way
  // reaches a tab that is still connected, and the web host's server is the
  // thing that would otherwise hold the process open.
  settle('host', () => platform.close());
  // And the home is given up once nothing here can write to it any more.
  settle('lock', () => {
    homeLock?.release();
    homeLock = null;
  });
}

/**
 * The question, asked where somebody can still answer it.
 *
 * The specific cost, not a generic "are you sure": somebody who knows what a
 * hangup costs here will read this and somebody who does not will learn it at
 * the moment it matters.
 */
function askAboutQuitting(connected: SessionId[]): QuitAnswer {
  const names = connected
    .map((id) => host?.summaries.find((entry) => entry.id === id)?.name ?? id)
    .join(', ');
  return platform.askAboutQuitting({
    title: t('app.quit.dialogTitle'),
    message:
      connected.length === 1
        ? t('app.quit.whoIsConnected.one', { name: names })
        : t('app.quit.whoIsConnected.many', { count: connected.length, names }),
    detail: t('app.quit.consequenceDetail'),
    confirm: t('app.quit.confirmButton'),
    cancel: t('app.quit.cancelButton')
  });
}

/**
 * The one decision about ending the app, consulted from both places.
 *
 * A window's own `close` asks it first, so declining actually keeps the
 * window; `before-quit` asks it again on the way through and gets the latched
 * answer rather than putting the same dialog up twice. See `quitGuard`.
 */
const quitting = quitGuard({
  connected: () => host?.connectedIds ?? [],
  ask: askAboutQuitting,
  ensureWindow: () => {
    const windowsOf = platform.windows;
    if (windowsOf !== null && windowsOf.count() === 0) windowsOf.open([]);
  },
  teardown
});

/** Whether a signal has already been answered. See `startClient`. */
let signalled = false;

/**
 * Puts the handlers above back, because **opening a socket takes them away**.
 *
 * Measured rather than reasoned, and it took a bisect to find. With no
 * connection — or with one that was *refused* — a SIGTERM runs the handler and
 * the client shuts down cleanly. The moment a connection is **established**,
 * the same signal to the same pid does nothing at all: the process stays alive,
 * the event loop keeps turning (a timer beside this one went on firing), and
 * `process.listenerCount('SIGTERM')` still reads 1. Node believes it is
 * listening; the operating system is not delivering.
 *
 * Whatever replaces the disposition does it somewhere below Node — Chromium's
 * network or IO threads are the obvious suspects and neither is ours to change.
 * What *is* ours is that `process.on` makes libuv call `sigaction` again, and
 * whoever registers last wins: taking the listeners off and putting them back
 * takes the signal back.
 *
 * Keyed on a connection reaching `connected`, because that is exactly the
 * measured trigger. Idempotent and free — reconnecting simply does it again —
 * and it deliberately does **not** run on a timer: a client that could be
 * Ctrl-C'd only three seconds out of four would be worse than one that says it
 * cannot be.
 *
 * A client that cannot be ended from the terminal that launched it is not a
 * cosmetic fault. On this server family an unclean disconnect is penalised and
 * can kill (docs/greatermud/combat.md), and the fallback everyone reaches for
 * is `kill -9`, which is precisely the disconnect the whole shutdown path
 * exists to avoid.
 */
function keepSignalsWorking(): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const listeners = process.listeners(signal);
    if (listeners.length === 0) continue;
    process.removeAllListeners(signal);
    for (const listener of listeners) process.on(signal, listener as NodeJS.SignalsListener);
  }
}

/**
 * Ends the process — but not before what it just said has actually gone.
 *
 * `teardown()` runs to completion without returning to the event loop, and
 * `app.exit` is immediate, so exiting on the next line kills the process with
 * its own explanation still in the pipe. Writing to a pipe is asynchronous in
 * Node whenever the buffer is not already empty, which on a quiet run it is and
 * on a busy one it is not — so this looked fine every time it was tried by hand
 * and failed every time under a harness, where the client's whole shutdown
 * reason vanished and it read as an app that had ignored the signal.
 *
 * It matters past the harness: that line is the only thing that says *where* a
 * client stopped, and somebody pressing Ctrl-C in the terminal that launched it
 * is exactly the person who needs it.
 *
 * Bounded, because a pipe nobody is reading never drains and the one thing
 * worse than losing the message is not exiting at all.
 */
function exitOnceItHasBeenSaid(code = 0): void {
  const leave = (): void => platform.exit(code);
  if (process.stdout.writableLength === 0) return leave();
  const deadline = setTimeout(leave, tuning().app.exitDrainMs);
  deadline.unref?.();
  process.stdout.once('drain', () => {
    clearTimeout(deadline);
    leave();
  });
}
