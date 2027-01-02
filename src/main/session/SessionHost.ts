/**
 * Every loaded session, and the per-character machinery around each one.
 *
 * `src/main/index.ts` used to hold `session`, `log` and `capture` as three
 * module-level singletons, which is the shape that made one character the only
 * possible number. This owns a map of them instead, keyed by session id, and is
 * the only thing that creates or destroys one.
 *
 * Three rules it exists to keep (docs/profiles.md §4):
 *
 * - **A session belongs to the app, not to a window.** Nothing here is reached
 *   from a window lifecycle; closing a window must never disconnect a
 *   character, and only `disposeAll` on quit ends anything.
 * - **One session per profile.** `ensure` returns the existing slot rather than
 *   building a second — the same character logged in twice is never useful and
 *   the server drops one of them.
 * - **Everything it publishes is addressed.** The sink closes over the slot's
 *   id, so a session physically cannot emit an unaddressed fact.
 *
 * The realm graph is passed in and shared: 55,806 rooms are parsed once and are
 * immutable afterwards, and the per-session state pathfinding needs is passed
 * per query rather than held per graph.
 */
import path from 'node:path';

import { t } from '../app/i18n';
import { errorMessage } from '../../shared/values';
import { shownCommand } from '../automation/CommandQueue';
import { WIRE_KINDS, activityLine } from '../../shared/debug';
import type { Loop } from '../../shared/loops';
import { saysMore, type CharacterState } from '../../shared/character';
import { readOffScreen, type AutomationSnapshot } from '../../shared/automation';
import { RATING_PENDING, type HuntRating } from './huntRater';
import type { RoomReference } from '../../shared/world';
import { isPrinted } from '../../shared/decisionSettings';
import { Backscroll } from './Backscroll';
import { MarkBook } from './MarkBook';
import { MessagePills } from './MessagePills';
import { MARKS_FILE } from './markFile';
import { SessionCapture } from './SessionCapture';
import { ACTIVITY_SUFFIX } from './filename';
import { SessionLog } from './SessionLog';
import { Reconnect } from './Reconnect';
import { LowLivesHold } from './LowLivesHold';
import type { ExtensionDeps } from './extensionWiring';
import type { LoadedExtension } from '../extensions/ExtensionLoader';
import type { LayerWrite } from '../../shared/extensions';
import { SessionManager } from './SessionManager';
import { WalkedRooms } from './WalkedRooms';
import { ArrivalReads, type ArrivalSources } from './ArrivalReads';
import type { LegWorker } from './LegReads';
import type { InternalConfig } from '../../shared/internal';
import type { WorldGraph } from '../world/WorldGraph';
import type { RealmLoreView } from '../../shared/lore';
import type { SpellLore } from '../../shared/spell-messages';
import type { ShippedSentences } from '../../shared/sentences';
import type { FightSimulator } from '../../shared/simulator';
import type { SharedSheet } from '../../shared/peers';
import { alsoTold, type FightRecord, type FightSink } from '../../shared/fights';
import { partyRecap } from './partyRecapFigures';
import type { Fallen } from './PilePickUp';
import { recapLines } from './partyRecap';
import type { HarmSink } from '../../shared/harm';
import type { KillsOf } from '../../shared/mapPiece';
import type { RealmMemory } from '../../shared/memory';
import type { RealmFinds } from '../../shared/finds';
import type { GearSet } from '../../shared/gear';
import type { GearHabits } from '../../shared/gearSwaps';
import { isOwnName } from '../../shared/players';
import type { RealmShops } from '../../shared/shops';
import type { RealmDescriptions } from '../../shared/descriptions';
import type { RealmFloor } from '../../shared/floor';
import type { LearnedLoginRecord } from '../../shared/loginLearning';
import type { SshAccess } from '../net/ssh';
import {
  Push,
  type Addressed,
  type Notice,
  type SessionId,
  type SessionSummary,
  type ShownPush
} from '../../shared/ipc';
import { terminalWords, uiWords, type AppConfig, type ConfigSwitch } from '../../shared/config';
import type { RealmWords } from '../../shared/profiles';
import {
  dialledAddress,
  realmName,
  realmOf,
  sameTarget,
  type ConnectionState,
  type ConnectionTarget,
  type Realm
} from '../../shared/types';
import type { RealmFamily as RealmWord } from '../../shared/character';
import type { RealmPlayers } from '../../shared/players';
import type { RealmUnread } from '../../shared/unread';
import type { RealmDestinations } from '../world/DestinationBook';
import type { CharacterRecord, KeptLives, KeptRoom } from '../../shared/belongings';
import type { KeptSpeed } from '../../shared/hunting';
import type { LowLivesAnswer } from '../../shared/lives';
import type { TalkSink } from './TalkLog';
import { readByEveryWindow } from '../../shared/notifications';
import { talkOf } from '../../shared/talk';
import type { Block } from '../../shared/blocks';
import { stampChunk, unstamped } from '../../shared/stamps';
import { SessionDebug } from './SessionDebug';
import type { AliasFile } from './aliasAnswers';
import type { StatedPair } from '../../shared/pairs';
import type { PartyUpdate } from '../../shared/partyUpdate';

export interface SessionSlot {
  readonly id: SessionId;
  readonly manager: SessionManager;
  /** The realm data the session was built on, kept until the character's tab closes. */
  readonly world: WorldGraph | undefined;
  /** What a terminal needs to catch up when it attaches. See `Backscroll`. */
  readonly backscroll: Backscroll;
  /** What each marked line in the backscroll is marked with now (todo 143). See `MarkBook`. */
  readonly marks: MarkBook;
  /** The rooms it walked, for the Map card's trail. */
  readonly walked: WalkedRooms;
  /**
   * Dialling this character back when a connection is *lost*. See `Reconnect`.
   *
   * Per slot rather than per host: the ladder, the address and the outage's
   * clock are all facts about one character's connection, and four characters
   * on a link that dropped are four outages that each end when their own does.
   */
  readonly reconnect: Reconnect;
  /** Every dial asks it first: a character low on lives waits for the player. See `LowLivesHold`. */
  readonly lowLives: LowLivesHold;
  /** The messages shown over its console while they are true. See `MessagePills`. */
  readonly pills: MessagePills;
  log: SessionLog | null;
  /** The client's own record of the session beside the log: see `activityLine`. Open whenever `log` is. */
  activity: SessionLog | null;
  capture: SessionCapture | null;
  /**
   * Where the last dial went and where its files were named, while nothing
   * has connected since: the next dial there writes on in them. `null` once a
   * socket opens. See `dial`.
   */
  unanswered: { readonly target: ConnectionTarget; readonly directory: string } | null;
  /** The realm the session's records are keyed on: the last known at a dial, then the menu's choice (todo 34). */
  realm: Realm | null;
  /**
   * The debug ring, for the debug window and for a bug report.
   *
   * Not `| null` and never opened or closed: unlike the log and the capture it
   * is not a file and costs nothing to keep, and a trace that only exists once
   * somebody has turned it on is one that never holds the surprise they turned
   * it on for. See `SessionDebug`.
   *
   * **The exposure that comes with being unconditional, stated rather than
   * inherited.** Outbound commands are masked by `Publisher.reportable`,
   * armed three ways: on a prompt the *classifier typed* (`prompt-password` or
   * `prompt-new-password`), by `LoginAutomator` filling a `{password}` in — the
   * arm that covers a realm whose prompt this client does not recognise, since
   * the script answers it whatever it is called — and an exact match against
   * the configured password. What none of them covers is a password the player
   * types *by hand* at an unrecognised prompt, and one that is not the
   * configured one: a second account, or one being created. That has always
   * been true of the capture, and the capture is opt-in and stays on the
   * player's disk; this ring is always on and exists to be *sent to somebody
   * else*, which makes the same gap a different size. The answer when it bites
   * is a pattern, in `patterns.ts`, from a capture — not a second redactor
   * here.
   */
  readonly debug: SessionDebug;
  /** The last character name published, so the roster is republished on change. */
  named: string | null;
  /** The character as the windows were last sent it, so one that says no more is not sent (`saysMore`). */
  shown: CharacterState | null;
  /** The trace every window was last sent, so one moving nothing they read goes only where the character is on screen (`readOffScreen`). */
  traced: AutomationSnapshot | null;
  /** Where `@relog` dials once its hang-up has closed the socket (todo 118); null otherwise. */
  redialTo: ConnectionTarget | null;
}

export interface SessionHostOptions {
  /**
   * The realm *this character* plays against, loaded if it has to be.
   *
   * Asked as a session is built and kept with it (`SessionHost.worldFor`), and
   * per session rather than global: the client ships one realm and anybody on a
   * derivative has their own, so two characters on two realms is the ordinary
   * case this exists for. A route planned against the wrong realm sends a
   * character somewhere that does not exist.
   */
  worldFor(id: SessionId): WorldGraph | undefined;
  /** Set one automation switch, live and then in the character's file; whether it was written. */
  flipSwitch?(id: SessionId, name: ConfigSwitch, on: boolean): boolean;
  /** Takes a row off a character's supplies list on disk (`FoundSupplies`); whether it was written. */
  dropSupply?(id: SessionId, name: string): boolean;
  /** This character's own aliases as its file writes them (todo 134). */
  ownAliases?(id: SessionId): readonly StatedPair[];
  /** Write one alias into a character's file, null removing it: the error, or null. */
  writeAlias?(id: SessionId, word: string, line: string | null): string | null;
  /** The shipped loops, read once (`LoopCatalogue`). */
  loopShelf?(): readonly Loop[];
  /** The room a MegaMUD code names on this character's realm (`RoomNicknames`), or null. */
  roomCoded?(id: SessionId, code: string): RoomReference | null;
  /** Whether the bundled room pictures have one for this realm's map and room (todo 20261020-2015-01). */
  roomArtShipped?(realm: RealmWord | null, map: number, room: number): boolean;
  /** Whether the art server's limit holds new room drawings, for every character. */
  roomArtHeld?(): boolean;
  /** Always Update's hold for a party leader (`PartyUpdates.for`); null before it is built. */
  partyUpdateFor?(id: SessionId): PartyUpdate | null;
  /**
   * What is known about the monsters and attack spells on *this character's* realm.
   *
   * Per session for the same reason the realm is: two characters on two realms
   * is the ordinary case, and a giant rat's health on one says nothing about a
   * giant rat's health on the other.
   */
  loreFor(id: SessionId): RealmLoreView;
  /**
   * The realm's spell sentences for *this character's* realm — shipped and
   * learned — per session for the reason `loreFor` is. Optional: a host with
   * no table leaves the tracker reading buffs from the frames alone.
   */
  spellLoreFor?(id: SessionId): SpellLore;
  /**
   * The shipped emote and death-sentence tables, one pair for every session.
   * Optional: a host without them leaves both to the frames and the lore.
   */
  sentences?(): ShippedSentences;
  /** Where every session's fight trials run: the app's one worker pool (`SimulatorPool`). */
  simulator?: FightSimulator;
  /** The fresh sheets other players share with a character (`Peers.sheetsFor`). */
  peerSheets?(id: SessionId): readonly SharedSheet[];
  /**
   * Where what *this character* learns about the realm is kept.
   *
   * Per character, not per realm, unlike the monster lore beside it — and the
   * difference is the point. How much health a giant rat has is a fact about
   * the world that any character may as well have learned; that somebody found
   * a way down a cliff is a fact about where that character has *been*.
   */
  memoryFor(id: SessionId): RealmMemory | undefined;
  /**
   * Where this character's fights are written down.
   *
   * Per character, like the memory beside it and for the same reason: what a
   * fight cost depends on the level, the class and the gear of the character
   * that fought it, and mixing two of them into one file makes both unusable.
   */
  fightsFor(id: SessionId): FightSink;
  /** This character's last kill of each monster, from its fight log; none known when absent. */
  killsFor?(id: SessionId): KillsOf;
  /** Plans this character's long routes off the thread that reads the sockets; on it when absent. */
  legPlannerFor?(id: SessionId): LegWorker['plan'];
  /** Where this character's walk has its rooms weighed and its monsters timed; no estimate when absent. */
  arrivalsFor?(id: SessionId): ArrivalSources;
  /** What each monster did to the character, beside its fights (todo 26); kept nowhere when absent. */
  harmFor?(id: SessionId): HarmSink;
  /**
   * Where this character's conversation is written down, and read back from.
   *
   * Per character, like the fights: whom Rand talks to is not whom Probe
   * does, and a telepath belongs on exactly one Talk card. See `TalkLog`.
   */
  talkFor(id: SessionId): TalkSink;
  /**
   * The directory this character's console output is kept in between
   * launches, so the terminal opens where it was left. See `Backscroll`.
   */
  backscrollFor(id: SessionId): string;
  /** Settles once the old one-file backscrolls are split; none to wait for when absent. */
  backscrollSplit?: Promise<void>;
  /**
   * The installed extensions (todo 84), the client's home each keeps its
   * records under, and how a character's settings are written when the
   * player keeps an extension's. Optional: a test runs none.
   */
  extensions?: {
    loaded(): readonly LoadedExtension[];
    home: string;
    /** The folder one extension keeps one character's records in. */
    records(name: string, id: SessionId): string;
    keep(id: SessionId, writes: readonly LayerWrite[]): string | null;
  };
  /**
   * What is known about the other players on *this character's* realm.
   *
   * Per realm, like the lore, and keyed by the realm (`Realm`): what Soul
   * wears is a fact about Soul, and every character on the realm shares it —
   * live, and across restarts. See `PlayerBook`.
   */
  playersFor(id: SessionId): RealmPlayers;
  /**
   * Where this character has walked: its own list, filed by the realm *file*
   * rather than the address dialled, unlike `playersFor`, since a destination
   * is a room **id** and an id only means a place within the data that defines
   * it. See `DestinationBook`.
   */
  destinationsFor(id: SessionId): RealmDestinations;
  /**
   * Which realm a dial at `target` is, before its menu says (todo 34): the one
   * this character's record last played at that address, else the address
   * alone. The menu's choice re-keys the session when it is read.
   */
  realmAt(id: SessionId, target: ConnectionTarget): Realm;
  /**
   * The same, for the realm a session plays. A character can be dialled at a
   * saved realm other than its own from the palette, and what it learns there
   * is that realm's; a dial and the menu's choice re-key the session with this.
   */
  playersAt(realm: Realm): RealmPlayers;
  /**
   * The lines the parser did not read in the realm a session plays, for the
   * debug window (todo 73). Keyed like `playersAt`.
   */
  unreadAt(realm: Realm): RealmUnread;
  /**
   * Where the realm's speed is kept (`WorldBook`), so every character playing
   * it starts on the figure last read. Optional for a test, which keeps nothing.
   */
  speedAt?(realm: Realm): KeptSpeed;
  /**
   * Where *this character's own* record is kept — what each bank holds and what
   * was in each worn slot — for the realm it plays.
   *
   * Per character **and** per realm, which no other record here is. Neither
   * fact is shared the way the lore and the player book are — Rand's savings
   * are not Probe's, and neither is the kit on Rand's back — and neither is
   * portable the way the memory is, because the vault and the slots both
   * belong to the server. So both keys are needed, and a dial and the menu's
   * choice are where the second one is known.
   */
  belongingsAt(id: SessionId, realm: Realm): CharacterRecord;
  /**
   * Where what a `search` turns up is written down.
   *
   * Keyed on the world file and the realm played (`playedKey`, todo 34), and
   * read through the realm at each ask, so a menu's choice moves it: a second
   * character re-learning a find spends a search to be told what the first
   * already knew, and Paradigm's PvE finds are not in its PvP. Optional: a
   * test and the anonymous case write nothing down.
   */
  findsFor?(id: SessionId): RealmFinds | undefined;
  /** Where each counter's `list` is written down, keyed like `findsFor`. */
  shopsFor?(id: SessionId): RealmShops | undefined;
  /** What each player was seen wearing to rest and to fight, keyed like `findsFor`. */
  gearHabitsFor?(id: SessionId): GearHabits | undefined;
  /** Where each room's description is written down as it is read, keyed like `findsFor`. */
  descriptionsFor?(id: SessionId): RealmDescriptions | undefined;
  /** Where the items seen lying in a room are kept, for an item's lookup. */
  floorFor?(id: SessionId): RealmFloor | undefined;
  /** Where this character's learned login is kept (`CHARACTER_RECORDS.login`). */
  learnedLoginFor?(id: SessionId): LearnedLoginRecord;
  /** What this character logs in to an SSH server with (`SshLogin`). */
  sshFor?(id: SessionId): SshAccess;
  /**
   * Where this character's record last placed it, read from the record for the
   * realm its file says it plays, so the tab draws that room before any dial.
   */
  lastRoomFor?(id: SessionId): KeptRoom | null;
  /** A character rated at every lair place and loop of its realm (`HuntRater`); undefined before the planner is up. */
  huntRated?(id: SessionId, state: CharacterState): HuntRating | undefined;
  /** The lives the character's record last read on the realm at `target`, before a dial there. */
  livesAt(id: SessionId, target: ConnectionTarget): KeptLives | null;
  /**
   * The realm played named its own data (`SessionSink.realmTold`).
   *
   * Handed the realm actually played, like `playersAt`, because the word is
   * the server's and a character dialled ad hoc at another saved realm heard
   * that realm's. Optional: a test and the anonymous case remember nothing.
   */
  realmTold?(id: SessionId, realm: Realm, word: RealmWord): void;
  /**
   * A session has just established a socket.
   *
   * Reported because of a platform behaviour rather than a domain one: opening
   * a connection is the moment the main process stops acting on `SIGTERM`, and
   * `src/main/index.ts` takes the signal back. Optional, because nothing in a
   * test needs it and nothing here depends on it happening.
   */
  onConnected?(): void;
  /**
   * A session left the host, by an unload, its file going or quitting: what
   * main keeps per session outside the slot (the Map card's placement) goes
   * with it. Optional, for `onConnected`'s reason.
   */
  removed?(id: SessionId): void;
  /** Each state the character publishes, for what main keeps beside the window (the portrait). */
  characterSeen?(id: SessionId, state: CharacterState): void;
  /** Each line read live, outside a listing: the living portrait's clips (todo 20261212-0111-01). */
  blockSeen?(id: SessionId, block: Block): void;
  /**
   * Republishes the character roster.
   *
   * A callback rather than a `toAll(Push.sessions, …)` from here, because the
   * roster is the one thing that genuinely **differs per window**: which
   * characters exist is the same everywhere, and which of them a given window
   * has *tabs* for is not. Broadcasting the full list would put a tab for a
   * popped-out character back in the window it left.
   */
  publishRoster(): void;
  /**
   * The options *this character* runs under.
   *
   * Per session, not global, because a profile is an overlay: a healer and a
   * warrior do not want the same standing rules, and a class with no mana wants
   * no mana bar. Read fresh every time, so a hot-reloaded options file — or an
   * edited profile — is never stale.
   */
  configFor: (id: SessionId) => AppConfig;
  /**
   * What *this character's* realm calls things: its locate word and its coins
   * (`Profile.locate`, `.coins`).
   * Read through, like `configFor`, so an edited realm or profile reaches a
   * session already playing.
   */
  wordsFor: (id: SessionId) => RealmWords;
  /**
   * Whether *this character* wants a lost connection dialled back.
   *
   * Read through rather than captured, like `configFor` and for the same
   * reason: profiles are watched, so switching it off has to reach a session
   * that is already counting down.
   *
   * A character with no profile file answers `false`. That is the session
   * whose file went while its socket was up — it is on its way out and stays
   * only until it is idle (docs/profiles.md), so dialling it back is the one
   * thing that would keep it.
   */
  autoReconnect: (id: SessionId) => boolean;
  /** The character's `reconnectTries`, read through like `autoReconnect`; 0 (never stop) for one with no file. */
  reconnectTries: (id: SessionId) => number;
  /** The character's `lowLives`, read through like `autoReconnect`; 0 for one with no file. */
  lowLives: (id: SessionId) => number;
  /**
   * The client's own settings — which of its commands stay out of the
   * console. One file for every session, read fresh like the options are.
   */
  internal: () => InternalConfig;
  /** How a session should be shown in a tab rail. */
  label: (id: SessionId) => { name: string; server: string; accent: string };
  logDirectory: () => string;
  /** The byte stream: routed only to windows showing this session. */
  toAttached: <T>(channel: string, message: Addressed<T>) => void;
  /**
   * The per-line diagnostics feed: attached windows that asked for it.
   *
   * `Push.line` fires at stream rate and only the Stream card reads it, which
   * is hidden by default — so the common case must not pay a serialisation per
   * framed line. A window opening the card catches up with `Invoke.getLines`.
   */
  toDiagnostics: <T>(channel: string, message: Addressed<T>) => void;
  /**
   * The debug view's feed: attached windows showing the view.
   *
   * A route of its own rather than `toDiagnostics`, because this produces
   * several records per framed line where that produces one, and only the
   * debug view reads it — see `Send.debugFeed`.
   */
  toDebugging: <T>(channel: string, message: Addressed<T>) => void;
  /**
   * A block: every window where each reads it (`readByAll`), else the
   * windows showing a view that reads every block of the character.
   */
  toBlockReaders: <T>(channel: string, message: Addressed<T>, readByAll: boolean) => void;
  /**
   * What only a character's own cards draw (`SHOWN_PUSHES`): the windows with
   * it on screen, and every window when each reads what moved (`readByAll`).
   */
  toShowing: <T>(channel: ShownPush, message: Addressed<T>, readByAll: boolean) => void;
  /** Coalesced facts: routed to every window, which may render a tab for it. */
  toAll: (channel: string, payload: unknown) => void;
  notice: (notice: Notice) => void;
}

export class SessionHost {
  private readonly slots = new Map<SessionId, SessionSlot>();

  constructor(private readonly options: SessionHostOptions) {}

  get ids(): SessionId[] {
    return [...this.slots.keys()];
  }

  has(id: SessionId): boolean {
    return this.slots.has(id);
  }

  /**
   * A thing a window or a remote asked of one session, or of the whole client
   * when `id` names none (a settings write reaches every character).
   */
  recordAction(id: SessionId, tag: string, text: string): void {
    const slot = this.slots.get(id);
    if (slot) slot.debug.action(tag, text);
    else for (const each of this.slots.values()) each.debug.action(tag, text);
  }

  get(id: SessionId): SessionSlot | undefined {
    return this.slots.get(id);
  }

  /**
   * The realm data a character is played on: an open one's own, whatever its
   * realm has said or its settings name since, and the loaded one before that.
   */
  worldFor(id: SessionId): WorldGraph | undefined {
    const slot = this.slots.get(id);
    return slot === undefined ? this.options.worldFor(id) : slot.world;
  }

  /** What a window needs to draw its tab rail. */
  get summaries(): SessionSummary[] {
    return [...this.slots.values()].map((slot) => {
      const { name, server, accent } = this.options.label(slot.id);
      return {
        id: slot.id,
        name,
        server,
        accent,
        state: slot.manager.state,
        retrying: slot.reconnect.pending,
        remote: null
      };
    });
  }

  /** The slot for an id, created if this is the first time it is asked for. */
  ensure(id: SessionId): SessionSlot {
    const existing = this.slots.get(id);
    if (existing) return existing;

    const config = this.options.configFor(id);
    const world = this.options.worldFor(id);

    /*
     * Built before the manager, because the sink below closes over it. It needs
     * only the id: where to dial and whether to bother are both read at the
     * point of use, so nothing here pins a value the player can still change.
     */
    // Before the ladder, which asks it before every rung.
    const lowLives = new LowLivesHold({
      livesAt: (target) => this.options.livesAt(id, target),
      floor: () => this.options.lowLives(id),
      automationOn: () => this.options.configFor(id).automation.enabled,
      ask: (ask) => this.options.toAll(Push.lowLives, { session: id, payload: ask }),
      notice: (message) => this.options.notice({ session: id, message })
    });

    const reconnect = new Reconnect({
      enabled: () => this.options.autoReconnect(id),
      maxTries: () => this.options.reconnectTries(id),
      held: (target) => lowLives.holds(target),
      // `dial` rather than `connect`, deliberately: `connect` calls a scheduled
      // retry off, and a retry calling itself off is a ladder with one rung.
      dial: (target) => this.dial(this.ensure(id), target),
      // The rail draws it and the tab's dial acts on it, so a retry armed or
      // called off is a roster change like any other.
      changed: () => this.options.publishRoster(),
      notice: (message) => this.options.notice({ session: id, message })
    });

    /*
     * The sink closes over `id`, which is the whole point: a session has no way
     * to publish something that does not say which character it came from.
     *
     * It also closes over `slot`, declared below it: the manager and the slot
     * need each other, and the closures are the side of that cycle that can
     * wait. The wire's closures run only once bytes arrive or a command goes
     * out, after `connect`. The manager can say something, and an extension
     * can call its host, while the manager is being built (2026-10-01: a
     * notice reaching for the capture stopped the client), so those look the
     * slot up in `slots` instead.
     */
    /*
     * Built before the sink that feeds it, like `reconnect` above. The push
     * goes only to windows showing the view — the recording is unconditional
     * and the *serialisation* is what is paid for, which is `Push.line`'s rule
     * applied to a feed that produces several records per line rather than one.
     * Its own route for exactly that reason: sharing the diagnostics flag, a
     * window with the Stream card open paid for records nothing in it read.
     */
    const debug = new SessionDebug((record) => {
      this.options.toDebugging(Push.debug, { session: id, payload: record });
      // Looked up, not closed over: the slot is built after this.
      if (!WIRE_KINDS.includes(record.kind))
        this.slots.get(id)?.activity?.write(activityLine(record), record.at);
    });

    // Beside the backscroll segments its line ids are written into, and bounded by them.
    const marks = new MarkBook({
      lines: config.terminal.scrollback,
      file: path.join(this.options.backscrollFor(id), MARKS_FILE),
      changed: (changes) => this.options.toAttached(Push.marks, { session: id, payload: changes }),
      onProblem: (message) => this.options.notice({ session: id, message })
    });

    const pills = new MessagePills((shown) =>
      this.options.toAll(Push.pills, { session: id, payload: shown })
    );
    // A walk or a lap stopped ends what it was held for, and an idle character says nothing more.
    const moved = (): void => {
      const mine = this.slots.get(id);
      if (mine) pills.observe(mine.manager.character);
    };

    // Where what each room says is written down, opened once for the session.
    const descriptions = this.options.descriptionsFor?.(id);
    const floor = this.options.floorFor?.(id);
    const legPlanner = this.options.legPlannerFor?.(id);
    const manager = new SessionManager(
      {
        /*
         * Straight to the capture and nowhere else. Raw bytes are for
         * after-the-fact analysis, not for anything on the paint path.
         */
        bytes: (payload) => slot.capture?.bytes(payload),
        /*
         * The whole decoded stream, for the records: what the server said.
         * The log and the capture are what a disagreement is settled from,
         * and a line the console chose not to show still happened.
         */
        decoded: (text) => {
          slot.log?.write(text);
          slot.capture?.text(text);
          // The debug window's `in` records: what the server actually sent,
          // before the feed decided what the console is shown.
          debug.text(text);
        },
        /*
         * What the console shows, for the console — and for the backscroll,
         * because the backscroll is replayed *into* the console on attach
         * and must be what it would have painted.
         */
        data: (chunk) => {
          // The marks as they stand now: a change made before the chunk rides in it.
          const lines = marks.painted(chunk.lines?.map((line) => line.id) ?? []);
          const painted = { ...stampChunk(chunk), ...(lines.length > 0 ? { marks: lines } : {}) };
          slot.backscroll.write(painted.text);
          this.options.toAttached(Push.data, { session: id, payload: painted });
        },
        line: (line) => {
          // The capture is a record and gets every line; the push is a paint
          // concern and goes only where something is showing it.
          slot.capture?.line(line);
          debug.line(line);
          this.options.toDiagnostics(Push.line, { session: id, payload: line });
        },
        block: (block, collecting) => {
          debug.block(block);
          // Before the tracker reads the line, so the room is the one it came in.
          if (!collecting && slot.realm !== null) {
            const { name, map, number } = slot.manager.character.room;
            this.options.unreadAt(slot.realm).observe(block, { name, map, number }, block.at);
          }
          const message = { session: id, payload: block };
          this.options.toBlockReaders(Push.block, message, readByEveryWindow(block));
          if (!collecting) this.options.blockSeen?.(id, block);
          // What was said outlives the socket: the Talk card's history is
          // written down and seeded back into the next attach's snapshot.
          const talk = talkOf(block);
          if (talk !== null) this.options.talkFor(id).append(talk);
        },
        character: (state) => {
          /*
           * A state that says no more than the windows hold is not sent them: a
           * status line restating the last one moves when it was read and
           * nothing else, and it is over half of a character's updates. The
           * session's modules are still told of each (`SessionManager.act`).
           */
          slot.walked.seen(state, Date.now());
          pills.observe(state);
          if (slot.shown === null || saysMore(slot.shown, state)) {
            slot.shown = state;
            debug.characterState(state);
            this.options.toAll(Push.character, { session: id, payload: state });
          }
          // What the room said, for the next pass over the world's look (todo 140).
          descriptions?.saw(state.room, Date.now());
          // And what lay on its floor, for an item's lookup.
          floor?.saw(state.room, Date.now());
          this.options.characterSeen?.(id, state);
          /*
           * A tab is named after the character, and the realm does not say who
           * that is until the stat sheet arrives. Without this the rail keeps
           * showing the profile's filename for the whole session and only
           * corrects itself on the next connection change.
           */
          if (state.name !== slot.named) {
            slot.named = state.name;
            this.options.publishRoster();
          }
        },
        // Its own push (todo 730), recorded as the character is.
        players: (registry) => {
          debug.players(registry);
          this.options.toAll(Push.players, { session: id, payload: registry });
        },
        walk: (progress) => {
          debug.walk(progress);
          this.options.toAll(Push.walk, { session: id, payload: progress });
          moved();
        },
        // Where a walk was headed. Nothing is pushed to a window: the palette
        // asks for the recent list when somebody types, so a record kept on
        // every leg of a loop would be a push per step for a list nobody has
        // open.
        destination: (room, name) => this.options.destinationsFor(id).remember({ id: room, name }),
        loop: (progress) => {
          debug.loop(progress);
          this.options.toAll(Push.loop, { session: id, payload: progress });
          moved();
        },
        automation: (snapshot) => {
          debug.automation(snapshot);
          // Every window reads the pace and whether anyone is at the keyboard; the rest is the cards'.
          const all = readOffScreen(slot.traced, snapshot);
          if (all) slot.traced = snapshot;
          this.options.toShowing(Push.automation, { session: id, payload: snapshot }, all);
        },
        verdict: (appraisal) =>
          this.options.toShowing(Push.verdict, { session: id, payload: appraisal }, false),
        asks: (offers) => this.options.toAll(Push.asks, { session: id, payload: [...offers] }),
        statsBase: (base) => this.options.toAll(Push.statsBase, { session: id, payload: base }),
        switchAutomationNow: (name, on) => this.switchNow(id, name, on),
        dropSupply: (name) => this.options.dropSupply?.(id, name) ?? false,
        partyUpdate: () => this.options.partyUpdateFor?.(id) ?? null,
        keys: () => this.options.configFor(id).keys,
        portraits: () => this.options.configFor(id).art.enabled,
        roomLook: {
          wanted: () => this.options.configFor(id).art.rooms,
          held: () => this.options.roomArtHeld?.() ?? false,
          shipped: (realm, map, room) => this.options.roomArtShipped?.(realm, map, room) ?? false
        },
        aliasFile: () => this.aliasFile(id),
        loopShelf: () => this.options.loopShelf?.() ?? [],
        roomCoded: (code) => this.options.roomCoded?.(id, code) ?? null,
        realmTold: (word) => {
          // The realm this connection actually plays, bound at the dial; a word
          // with no realm is a word about nowhere.
          if (slot.realm !== null) this.options.realmTold?.(id, slot.realm, word);
        },
        realmChosen: (chosen) => {
          const target = slot.manager.state.target;
          if (target === null) return;
          const realm = realmOf(target, chosen);
          if (slot.realm !== null && realmName(slot.realm) === realmName(realm)) return;
          slot.realm = realm;
          this.useRealm(slot);
        },
        state: (state) => {
          debug.connection(state);
          this.options.toAll(Push.state, { session: id, payload: state });
          // The tab rail renders connection phase, so the roster changes too.
          this.options.publishRoster();
          // And a socket that has just been established is the measured moment
          // this process stops answering SIGTERM. See `keepSignalsWorking`.
          if (state.phase === 'connected') {
            // This connection's files are its own: the next dial opens new ones.
            slot.unanswered = null;
            this.options.onConnected?.();
            // A low-lives "log in" covered the dial; a later drop is asked about again.
            lowLives.release();
          }
          // Where a lost connection would be dialled back to, and whether it
          // had lasted long enough to count as settled.
          reconnect.observe(state);
          if (state.phase === 'closed') pills.disconnected();
          pills.observe(slot.manager.character);
          if (state.phase === 'closed') this.relog(slot);
          // The realm took the party with the socket, and no remote hears that state.
          if (state.phase === 'closed') this.options.partyUpdateFor?.(id)?.following(null);
        },
        // A socket that went without this client asking. Only these are ever
        // dialled again — see `Reconnect` for what the other closes are.
        dropped: (why, stalledLogin) => reconnect.lost(why, stalledLogin),
        redial: () => {
          slot.redialTo = slot.manager.state.target;
        },
        telnet: (event) => {
          debug.telnet(event);
          this.options.toAll(Push.telnet, { session: id, payload: event });
        },
        notice: (message, decision, brief) => {
          debug.notice(message);
          // In the capture too: a refusal said only on screen left nothing to read afterwards.
          this.slots.get(id)?.capture?.notice(message, decision);
          if (brief !== undefined) pills.show(message, brief);
          else if (isPrinted(decision)) this.options.notice({ session: id, message });
        },
        legRefused: (leg) => this.slots.get(id)?.capture?.legRefused(leg),
        learned: (discoveries) =>
          this.options.toAll(Push.learned, { session: id, payload: discoveries }),
        finds: (finds) =>
          this.options.toShowing(Push.finds, { session: id, payload: finds }, false),
        shops: (shelves) => this.options.toAll(Push.shops, { session: id, payload: shelves }),
        reset: (notice) =>
          this.options.toAll(Push.characterReset, { session: id, payload: notice }),
        questSaid: (progress) =>
          this.options.toAll(Push.questSaid, { session: id, payload: progress }),
        questRun: (progress) =>
          this.options.toAll(Push.questRun, { session: id, payload: progress }),
        weeklies: (book) => this.options.toAll(Push.weeklies, { session: id, payload: book }),
        gearTrip: (progress) =>
          this.options.toAll(Push.gearTrip, { session: id, payload: progress }),
        sellRun: (progress) => this.options.toAll(Push.sellRun, { session: id, payload: progress }),
        partyHold: (hold) => {
          debug.partyHold(hold);
          this.options.toAll(Push.partyHold, { session: id, payload: hold });
        },
        queueRefused: (intent, refusal) =>
          // A login answer is refused like any command, and its text is the password.
          debug.refusal(shownCommand(intent), refusal, intent.priority),
        command: (command, source) => {
          // Already through `Publisher.reportable`, which is the one place
          // this client redacts a password. Both records take the same value.
          slot.capture?.out(command, source);
          debug.out(command, source);
        }
      },
      {
        world,
        automation: config.automation,
        login: config.connection.login,
        learnedLogin: this.options.learnedLoginFor?.(id),
        ssh: this.options.sshFor?.(id),
        lore: this.options.loreFor(id),
        memory: this.options.memoryFor(id),
        fights: alsoTold(this.options.fightsFor(id), (fight) => this.recap(id, fight)),
        harm: this.options.harmFor?.(id),
        kills: this.options.killsFor?.(id),
        ...(legPlanner === undefined
          ? {}
          : {
              legWorker: {
                plan: legPlanner,
                record: (message: string) => debug.action('route', message)
              }
            }),
        players: this.options.playersFor(id),
        spellLore: this.options.spellLoreFor?.(id),
        finds: this.options.findsFor?.(id),
        shops: this.options.shopsFor?.(id),
        lastRoom: this.options.lastRoomFor?.(id),
        huntRater: { rated: (state) => this.options.huntRated?.(id, state) ?? RATING_PENDING },
        marks,
        gearSwaps: {
          on: () => this.options.configFor(id).terminal.gearSwaps,
          setsOf: (player) => this.gearSetsOf(id, player),
          habits: this.options.gearHabitsFor?.(id)
        },
        sentences: this.options.sentences?.(),
        simulator: this.options.simulator,
        fallen: () => this.fallenFor(id),
        peerSheets: () => this.options.peerSheets?.(id) ?? [],
        words: () => this.options.wordsFor(id),
        extensions: this.extensionsFor(id)
      }
    );

    manager.configureInternal(this.options.internal());
    debug.settings(config.automation, uiWords(config.ui), terminalWords(config.terminal));
    // The walk's time to its destination, joined into every walk push.
    const sources = this.options.arrivalsFor?.(id);
    if (sources !== undefined) {
      const arrivals = new ArrivalReads({
        ...sources,
        reading: () => manager.routeReads.arrivalFigures(),
        changed: () => manager.walkPush.estimated(),
        record: (message) => debug.notice(message)
      });
      manager.walkPush.estimateFrom((walk) => arrivals.estimateFor(walk));
    }
    const slot: SessionSlot = {
      id,
      manager,
      world,
      backscroll: new Backscroll({
        lines: config.terminal.scrollback,
        dir: this.options.backscrollFor(id),
        after: this.options.backscrollSplit,
        onProblem: (message) => this.options.notice({ session: id, message })
      }),
      marks,
      walked: new WalkedRooms(),
      reconnect,
      lowLives,
      pills,
      log: null,
      activity: null,
      capture: null,
      unanswered: null,
      debug,
      named: null,
      shown: null,
      traced: null,
      realm: null,
      redialTo: null
    };
    this.slots.set(id, slot);
    /*
     * Warm the conversation log now, while nothing is being parsed: it reads
     * and prunes its file when it is constructed, and left to the lazy path
     * that work would land on the first conversation block — the parse path,
     * which is the one place a file read does not belong.
     */
    this.options.talkFor(id);
    this.options.publishRoster();
    return slot;
  }

  /**
   * Dials a session, opening its log and capture first.
   *
   * The realm the character is already in is refused, and that covers a
   * socket that has opened with the login under way: it reads `connected`.
   * Connecting elsewhere while connected is how servers are switched. A dial
   * still waiting on the socket is given up and made again (`dial`).
   */
  async connect(id: SessionId, target: ConnectionTarget): Promise<ConnectionState> {
    const slot = this.ensure(id);
    // A dial of any kind is the one `@relog` was waiting to make.
    slot.redialTo = null;
    /*
     * A Connect at the realm a reconnect is dialling back is that reconnect
     * dialling now, and a failure goes back on the ladder (todo 22). Any other
     * dial supersedes the scheduled one: left armed, the timer would fire into
     * the connection the player just made and tear it down. Either way a dial
     * that never connects is dialled again (`Reconnect.start`).
     */
    const ladder = slot.reconnect.redials(target);
    if (!ladder) slot.reconnect.cancel();
    if (this.alreadyThere(slot, target)) return slot.manager.state;
    // A character low on lives is asked about first, and the answer dials.
    if (slot.lowLives.holds(target)) {
      slot.reconnect.cancel();
      return slot.manager.state;
    }
    return ladder ? slot.reconnect.now(target) : slot.reconnect.start(target);
  }

  /** `@relog`'s hang-up has closed the socket: dial back as Connect does, low lives asked first. */
  private relog(slot: SessionSlot): void {
    const target = slot.redialTo;
    if (target === null) return;
    void this.connect(slot.id, target).catch((error: unknown) =>
      this.options.notice({
        session: slot.id,
        message: t('notices.session.relogFailed', { reason: errorMessage(error) })
      })
    );
  }

  /**
   * The same realm while already playing there is refused, and said: the dial
   * starts by hanging up. A tab that had not caught up showed a playing
   * character as offline, and its Connect logged the character in again
   * (2026-09-28). A different address still switches servers.
   */
  private alreadyThere(slot: SessionSlot, target: ConnectionTarget): boolean {
    const state = slot.manager.state;
    if (state.phase !== 'connected' || state.target === null || !sameTarget(state.target, target))
      return false;
    this.options.notice({
      session: slot.id,
      message: t('notices.session.alreadyConnected', { address: dialledAddress(state.target) })
    });
    return true;
  }

  /**
   * The player's answer to the low-lives question: switch automation off and
   * log in, log in, or stay offline. False for staying, for a question no
   * longer open, for a character already in that realm and for a switch that
   * could not be written, which logs nobody in; all but the stale question
   * are said.
   */
  async answerLowLives(id: SessionId, answer: LowLivesAnswer): Promise<boolean> {
    const slot = this.slots.get(id);
    const asked = slot?.lowLives.answered(answer) ?? null;
    if (slot === undefined || asked === null || this.alreadyThere(slot, asked.target)) return false;
    if (asked.switchOff && !this.switchNow(id, 'automation', false)) {
      this.options.notice({ session: id, message: t('session.lowLives.notSwitchedOff') });
      return false;
    }
    // A dial somebody asked for: one into an outage stays on the ladder.
    await slot.reconnect.start(asked.target);
    return true;
  }

  /**
   * A fight two or more of the party struck, written to the activity log when
   * `ui.partyRecap` is on. It is not shown on the message pill: at two kills a
   * minute the pill held nine recaps (Ray, 2027-01-02).
   */
  private recap(id: SessionId, fight: FightRecord): void {
    if (!this.options.configFor(id).ui.partyRecap) return;
    const recap = partyRecap(fight);
    if (recap === null) return;
    const slot = this.slots.get(id);
    // A record per line: one record is cut at `DEBUG_TEXT_LIMIT`.
    for (const line of recapLines(recap)) {
      slot?.debug.notice(line);
      slot?.capture?.notice(line);
    }
  }

  /** A character's own aliases, live as soon as written, as a switch is (`switchNow`). */
  private aliasFile(id: SessionId): AliasFile | null {
    const { ownAliases, writeAlias } = this.options;
    if (ownAliases === undefined || writeAlias === undefined) return null;
    return {
      // Unreadable, the list is said without its marks, and why.
      own: () => {
        try {
          return ownAliases(id);
        } catch (error) {
          this.options.notice({
            session: id,
            message: t('session.alias.unreadable', { error: errorMessage(error) })
          });
          return [];
        }
      },
      write: (word, line) => writeAlias(id, word, line)
    };
  }

  /** One switch set now: the profile store reconfigures this session before it writes the file. */
  private switchNow(id: SessionId, name: ConfigSwitch, on: boolean): boolean {
    return this.options.flipSwitch?.(id, name, on) ?? false;
  }

  /**
   * The dial itself, with no opinion about what asked for it.
   *
   * Split from `connect` so `Reconnect` can reach it: everything about
   * rotating the log and the capture and re-keying the realm records is the
   * same for a retry, and only calling a *scheduled* dial off is not.
   */
  private async dial(slot: SessionSlot, target: ConnectionTarget): Promise<ConnectionState> {
    const id = slot.id;

    /*
     * A dial with no answer yet is given up and made again (todo 22): nothing
     * has gone out on it, and refusing it locked a player out for 15 s of
     * every 30 while Paradigm restarted. `TelnetClient.connect` drops the old
     * socket, and the manager's own `connect` returns quietly on `DialCancelled`.
     */
    if (slot.manager.state.phase === 'connecting') {
      this.options.notice({ session: id, message: t('notices.session.dialAgain') });
    }

    const config = this.options.configFor(id);
    const directory = this.options.logDirectory();
    const problem = (message: string): void => this.options.notice({ session: id, message });

    /*
     * A fresh file per connection, so a reconnect does not interleave two
     * sessions into one log. Per connection and not per dial: the activity
     * record and the capture write at every attempt (`link connecting`, the
     * failure), so a realm that could not be reached left a pair of files
     * every few seconds: 68,470 of the 75,614 files in one log directory,
     * from two characters whose host did not resolve (measured 2026-11-30).
     * A dial to where the last one went, with no socket opened since, writes
     * on in the files that one named. The encoding and the directory count:
     * the first is in each file's header and the second is where it is.
     */
    const last = slot.unanswered;
    const carriesOn =
      last !== null &&
      sameTarget(last.target, target) &&
      last.target.encoding === target.encoding &&
      last.target.sshPort === target.sshPort &&
      last.directory === directory;
    slot.unanswered = { target, directory };

    if (config.logging.capture) {
      slot.capture ??= new SessionCapture({
        directory,
        maxBytes: config.logging.maxBytes,
        onProblem: problem,
        // Said when the file exists, not when the dial went out: a retry that
        // never connects creates no capture and should announce none.
        onOpened: (file) => problem(t('notices.session.capturing', { file }))
      });
      if (!(carriesOn && slot.capture.active)) slot.capture.open(target, undefined, id);
    } else {
      // Not awaited: see `SessionCapture.close`. What is deferred here is the
      // tail of a development recording that is off by default.
      void slot.capture?.close();
      slot.capture = null;
    }

    if (config.logging.enabled) {
      slot.log ??= new SessionLog({
        directory,
        maxBytes: config.logging.maxBytes,
        onProblem: problem
      });
      slot.activity ??= new SessionLog({
        directory,
        maxBytes: config.logging.maxBytes,
        suffix: ACTIVITY_SUFFIX,
        onProblem: problem
      });
      // Both or neither, at the same instant, so the two files carry one stamp.
      if (!(carriesOn && slot.log.active && slot.activity.active)) {
        const opened = new Date();
        slot.log.open(target, opened, id);
        slot.activity.open(target, opened, id);
      }
    } else {
      void slot.log?.close();
      void slot.activity?.close();
      slot.log = null;
      slot.activity = null;
    }

    // Keyed on where this connection actually goes, not where the character's
    // file says it lives: the two differ when a saved realm is dialled ad hoc.
    slot.realm = this.options.realmAt(id, target);
    this.useRealm(slot);
    return slot.manager.connect(target);
  }

  /** Re-keys a session's realm records on the realm its slot now plays. */
  private useRealm(slot: SessionSlot): void {
    if (slot.realm === null) return;
    slot.manager.useRealm(
      this.options.playersAt(slot.realm),
      this.options.belongingsAt(slot.id, slot.realm),
      this.options.speedAt?.(slot.realm)
    );
    // Finds and shops are read through the realm played at each ask, so only
    // the cards need telling: what they hold is the last realm's.
    const finds = this.options.findsFor?.(slot.id);
    const shops = this.options.shopsFor?.(slot.id);
    if (finds) {
      this.options.toShowing(Push.finds, { session: slot.id, payload: [...finds.all] }, false);
    }
    if (shops) this.options.toAll(Push.shops, { session: slot.id, payload: [...shops.all] });
  }

  /** The other characters played here on the realm `id` plays. */
  private companions(id: SessionId): SessionSlot[] {
    const realm = this.slots.get(id)?.realm;
    if (!realm) return [];
    return [...this.slots.values()].filter(
      (other) =>
        other.id !== id && other.realm !== null && realmName(other.realm) === realmName(realm)
    );
  }

  /** The gear sets of `player`, where it is another character played here on the realm `id` plays. */
  private gearSetsOf(id: SessionId, player: string): readonly GearSet[] {
    const other = this.companions(id).find((each) =>
      isOwnName(each.manager.character.name, player)
    );
    return other === undefined ? [] : this.options.configFor(other.id).automation.gear.sets;
  }

  /** The death piles of the other characters played here on that realm, for `get deathpile`. */
  private fallenFor(id: SessionId): Fallen[] {
    return this.companions(id).flatMap(({ manager }) => {
      const { name, deathPiles } = manager.character;
      return name === null || deathPiles.length === 0 ? [] : [{ player: name, piles: deathPiles }];
    });
  }

  /** What one character's extensions are handed: the slot's backscroll, empty until it exists. */
  private extensionsFor(id: SessionId): ExtensionDeps | undefined {
    const given = this.options.extensions;
    if (given === undefined) return undefined;
    return {
      extensions: given.loaded(),
      home: given.home,
      records: (name) => given.records(name, id),
      realm: () => {
        const realm = this.slots.get(id)?.realm;
        return realm ? realmName(realm) : null;
      },
      keep: (writes) => given.keep(id, writes),
      backscroll: async (lines) =>
        unstamped((await this.slots.get(id)?.backscroll.page(lines))?.text ?? '')
    };
  }

  /**
   * Re-reads every session's options after the file or a profile changed.
   *
   * Each session asks for its own, because two characters can now disagree
   * about what a rule set or a vitals threshold should be.
   */
  reconfigure(): void {
    for (const slot of this.slots.values()) {
      const config = this.options.configFor(slot.id);
      const { automation, connection, ui, filters } = config;
      slot.manager.configure(automation, connection.login, ui.rewrites, filters);
      slot.debug.settings(config.automation, uiWords(config.ui), terminalWords(config.terminal));
      slot.manager.configureInternal(this.options.internal());
      slot.backscroll.setLimit(config.terminal.scrollback);
      slot.marks.setLimit(config.terminal.scrollback);
      // A switch turned off ends what it was behind.
      slot.pills.observe(slot.manager.character);
    }
  }

  /**
   * The player's own disconnect.
   *
   * Through here rather than straight at the manager, because pressing
   * Disconnect has to call a scheduled redial off as well. A character sitting
   * at `closed` with a retry pending has nothing for `SessionManager.disconnect`
   * to close, so without this the button would look like it did nothing and
   * the timer would dial straight back in — and it is the one way somebody can
   * say *stop trying*.
   */
  disconnect(id: SessionId): ConnectionState | null {
    const slot = this.slots.get(id);
    if (!slot) return null;
    slot.reconnect.cancel();
    slot.lowLives.release();
    slot.pills.givenUp();
    return slot.manager.disconnect();
  }

  /** Disconnects and forgets one session. Its profile file is untouched. */
  remove(id: SessionId): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    // Before the manager: disposing it closes the socket, and a timer still
    // armed on a slot that has left the map would dial a session nobody owns.
    slot.reconnect.dispose();
    slot.manager.dispose();
    slot.pills.dispose();
    void slot.log?.close();
    void slot.activity?.close();
    void slot.capture?.close();
    // Synchronous, unlike the two above: what this loses at quit is the last
    // lines the console will show at the next launch, not a record's tail.
    slot.backscroll.close();
    slot.marks.close();
    this.slots.delete(id);
    this.options.removed?.(id);
    this.options.publishRoster();
  }

  /** Quitting. The only thing that ends a session other than an explicit unload. */
  disposeAll(): void {
    for (const id of [...this.slots.keys()]) this.remove(id);
  }

  /** Whether any character is still connected, for the quit confirmation. */
  get connectedIds(): SessionId[] {
    return [...this.slots.values()]
      .filter((slot) => slot.manager.state.phase === 'connected')
      .map((slot) => slot.id);
  }
}
