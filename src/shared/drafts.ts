/**
 * What a settings screen may ask the client to write down.
 *
 * These are the payloads that turn into **files on disk holding credentials**,
 * so they are parsed at the boundary and never merely checked — `asProfileDraft`
 * and `asServerDraft` return the typed value or `null`, so a caller cannot carry
 * on with something that only looked right. Same reasoning as `asRoute` and
 * `asConnectionTarget`: a malformed payload here is a character that dials
 * somewhere nobody chose, which is the failure mode a profile with no server is
 * refused for in the first place.
 *
 * Dependency-free, like the rest of `src/shared`.
 */
import {
  DENSITY_PREFERENCES,
  DEFAULT_CONFIG,
  REMOTES_RANGES,
  ENGAGE_POLICIES,
  firstWord,
  normalizeRewrites,
  normalizeHuntingAutomation,
  normalizeGear,
  normalizeQuests,
  type GearConfig,
  type HuntingAutomationConfig,
  normalizeTrain,
  type RewritesUiConfig,
  type TrainConfig,
  type DensityPreference,
  type EngagePolicy,
  POTION_WHENS,
  type PotionRule,
  type PotionWhen,
  type PartyConfig,
  PARTY_RANGES,
  type EncumbranceGate,
  type TabsPreference,
  CARDS_SIDES,
  ROUTE_VIEWS,
  type CardsSide,
  type RouteView,
  combatChoices,
  type CombatChoices,
  spellWeights,
  type SpellWeights,
  areaBounds,
  restNextDoorMinutesOf,
  type QuestsConfig,
  type SearchConfig
} from './config';
import { castOrderSettings, type CastOrderSettings, type Cure } from './castOrder';
import {
  DEFAULT_DROP,
  normalizeSupplies,
  outgrownChoices,
  type DropConfig,
  type OutgrownConfig,
  type SuppliesConfig
} from './packConfig';
import {
  loopChoices,
  movementChoices,
  type LoopChoices,
  type MovementChoices
} from './walkChoices';
import {
  DEFAULT_SAFETY,
  HANG_UP_RANGES,
  asRetreatStrategy,
  type RetreatStrategy,
  PVP_ACTIONS,
  type PvpAction
} from './safety';
import type { BlessingTarget } from './blessings';
import { asCastUntil, type CastUntil } from './castUntil';
import { normalizeMobRules, type MobRule } from './mobRules';
import { DENOMINATIONS, type Denomination } from './character';
import {
  DEFAULT_ALERT_DEBOUNCE_SECONDS,
  isAlertEvent,
  SEVERITIES,
  type AlertRule,
  type Severity
} from './notifications';

/** The words an `AlertRule.on` may be — the closed union's runtime half. */
import { asLoops, type Loop } from './loops';
import { fileSlug } from './files';
import { normalizeGameView, type GameViewConfig } from './gameViewConfig';
import { DEFAULT_ART, type ArtConfig } from './artConfig';
import { asPeerGrant, NO_PEER_GRANT } from './peerGrant';
import { DEFAULT_PEERS, type PeersConfig } from './peersConfig';
import { normalizeUpdates, type UpdatesConfig } from './updateConfig';
import { apiSwitches, type ApiSwitches } from './apiConfig';
import { statedRoomNames, type StatedRoomName } from './roomNicknames';
import { statedFilters, type StatedFilter } from './filters';
import { asCoinNames, type CoinNames } from './coins';
import { UI_STYLES, type UiStyle } from './uiStyles';
import { asGearWeights, type GearWeights } from './gearWeighing';
import { asLowLives } from './lives';
import { asLocateWord, DEFAULT_LOCATE, type LocateWord } from './locate';
import { DEFAULT_LOGGING, LOG_DAYS_MAX } from './logging';

/**
 * A load gate as the draft carries it: a closed union, so an unrecognised word
 * from a hand-edited file becomes `never` rather than being passed through to
 * a comparison that would silently never match.
 */
const GATES: readonly EncumbranceGate[] = ['never', 'medium', 'heavy'];
const asGate = (value: unknown): EncumbranceGate =>
  GATES.find(
    (known) =>
      known ===
      String(value ?? '')
        .trim()
        .toLowerCase()
  ) ?? 'never';
import { asReconnectTries, PROFILE_ACCENTS, type ProfileAccent } from './profiles';
import {
  DEFAULT_CONSOLE_PALETTE,
  DEFAULT_THEME,
  isConsolePalette,
  isDarkTheme,
  isThemePreference,
  type ConsolePalette,
  type ThemeId,
  type ThemePreference
} from './themes';
import { asSshServer, SSH_LOGINS, type SshLoginKind, type SshServer } from './ssh';
import { ENCODINGS, type StreamEncoding } from './types';
import { PARTY_RANK_CHOICES } from './partyRank';
import { fraction, int, isRecord, oneOf } from './values';
import { asStatedPairs, type StatedPair } from './pairs';
import { normalizeAsks, type AsksConfig } from './asks';
import { normalizeExtensionSwitches, type ExtensionSwitches } from './extensionSwitches';
import { isRemoteName, MOST_PLAYER_GRANTS, type RemoteGrant, type RemoteName } from './remotes';

/** See `ProfileDraft.loops`: a ceiling on a payload, not a limit on a loop. */
export const LOOP_LIMITS = { loops: 200, stops: 500 } as const;

/**
 * One loop, from a payload that crossed the IPC boundary.
 *
 * The Loops modal sends a loop main is about to write into a file the user
 * owns, so it is **parsed, not checked** — through `asLoops`, which is the one
 * place the client decides what a loop is, and under the same ceiling every
 * other loop payload passes: a window bug must not become an unbounded file on
 * disk. Null for anything that is not one, which the caller refuses out loud.
 */
export function asLoop(value: unknown): Loop | null {
  return asLoops([value], LOOP_LIMITS)[0] ?? null;
}

/** One menu this BBS asks, and the answer to give it. */
export interface LoginStepDraft {
  when: string;
  send: string;
  /**
   * Answer it every time it arrives, rather than once per connection.
   *
   * For a pager — `(N)onstop, (Q)uit, or (C)ontinue?` — which is asked once per
   * screenful, so it comes back because the answer worked. See
   * `LoginStep.repeat`, which this mirrors.
   */
  repeat?: boolean;
}

/** A saved place, and how to get through its menus. */
export interface ServerDraft {
  name: string;
  host: string;
  port: number;
  encoding: StreamEncoding;
  /** Its SSH server, null where it is reached by Telnet. */
  ssh: SshServer | null;
  /**
   * The menu script, in the order the menus arrive.
   *
   * On the server because that is what it belongs to: every character on one
   * BBS meets the same menus. See `Server.login`.
   */
  login: LoginStepDraft[];
  /**
   * The loops every character on this server may walk.
   *
   * On the server for the same reason the menus are: a loop names *rooms in a
   * realm*, so it is a fact about the place rather than about whoever is
   * walking it, and one recorded for a realm is worth having on every
   * character that plays there. Written as files under
   * `servers/<id>/loops/`, like every other loop — see `LoopStore`.
   */
  loops: Loop[];
  /**
   * The world every character here walks: empty follows what the realm calls
   * itself at its menu, `majormud` or `paradigm` pins a bundled world, and a
   * path names the realm's own database.
   *
   * On the realm for the same reason the menus and the loops are: a map is a
   * fact about the place. It used to sit on the character, which made it the
   * same answer written out once per character on that realm — and a character
   * added afterwards silently got a different map from the ones beside it. See
   * `Server.database`.
   */
  database: string;
  /**
   * How this realm's own monsters are treated, under every character's list.
   *
   * On the realm for the reason the loops are: it names monsters by the names
   * *this realm's* data spells, so it means nothing on another one, and every
   * character playing here wants the same answer. Merged rather than replaced
   * — a character's row for a monster wins and the rest of this list still
   * applies. See `Server.mobRules` and `mergeMobRules`.
   */
  mobRules: MobRule[];
  /** Whether a hang-up here is charged; null leaves it to the options file. See `Server.hangPenalties`. */
  hangPenalties: boolean | null;
  /** Whether bosses here drop into lootboxes. See `Server.lootboxes`. */
  lootboxes: boolean;
  /** How this realm is asked where a character stands. See `Server.locate`. */
  locate: LocateWord;
  /** What this realm calls the coins it renamed. See `Server.coins`. */
  coins: CoinNames;
  /** This realm's teleport, literally; empty states none. See `Server.fleeGoto`. */
  fleeGoto: string;
}

/**
 * Everything the options file holds that a form can state — `global/default.yaml`.
 *
 * The client's own settings, which every character inherits and any of them may
 * override in its own file. Deliberately **not** the whole file: `automation.
 * rules` and `automation.events` are lists of expressions with comments
 * explaining why, which is what YAML is genuinely good at and what this screen
 * has never covered. The rule is the one `CharacterForm` states: a section
 * exists when there is a typed block behind it, not because the nouns sort
 * cleanly — and a form field for a rule would be a second representation of
 * something the template already says better.
 *
 * `servers:` is absent because a server is a directory of its own now, with its
 * own page.
 */
export interface GlobalDraft {
  /**
   * What a new realm starts with: an address and the menu steps. No account and
   * no autoconnect — those belong to a character, and the anonymous session
   * that once spent them from here was retired 2026-08-29.
   */
  connection: {
    host: string;
    port: number;
    encoding: StreamEncoding;
    login: {
      steps: LoginStepDraft[];
    };
  };
  terminal: {
    fontFamily: string;
    fontSize: number;
    scrollback: number;
    cursorBlink: boolean;
    cursorStyle: 'block' | 'underline' | 'bar';
    timestamps: boolean;
    roomNumbers: boolean;
    gearSwaps: boolean;
    localEcho: boolean;
    lineOnEnter: boolean;
  };
  ui: {
    fontFamily: string;
    theme: ThemePreference;
    density: DensityPreference;
    tabs: TabsPreference;
    tabsAutoHide: boolean;
    cards: CardsSide;
    routeView: RouteView;
    style: UiStyle;
    activityBar: boolean;
    showHud: boolean;
    showLogo: boolean;
    partyRecap: boolean;
    /** Which sixteen the console paints with, or `theme` to follow the chrome. */
    consolePalette: ConsolePalette;
    /** Keep the console dark while the chrome is light. See `ConsoleUiConfig`. */
    consoleKeepDark: boolean;
    /** Which dark palette it wears when it does. Always a dark theme. */
    consoleDarkTheme: ThemeId;
    vitals: { hp: VitalDraft; mana: VitalDraft };
    alerts: ProfileDraft['alerts'];
    /** The status line and the listings everybody starts from. See `RewritesUiConfig`. */
    rewrites: RewritesUiConfig;
  };
  logging: {
    enabled: boolean;
    directory: string;
    capture: boolean;
    keepDays: number;
    fights: boolean;
    conversations: boolean;
    conversationDays: number;
    playerDays: number;
    maxBytes: number;
  };
  /** The game view's console (todo 140): where it docks open, and how opaque it is. */
  gameView: GameViewConfig;
  /** The art server (todo 20261019-0931-01): the address as typed, checked when saved. */
  art: ArtConfig;
  /** The peer gateway (todo 20261031-1156-01): the address as typed, checked when saved. */
  peers: PeersConfig;
  /** The channel the client updates itself from, and whether a download is used unasked. */
  updates: UpdatesConfig;
  /** The control API: its switch, port and whether other machines reach it. Never its password. */
  api: ApiSwitches;
  /** The player's own room names as the file states them, refused entries included (todo 153). */
  rooms: StatedRoomName[];
  /** The line filters as the file states them, refused entries included. */
  filters: StatedFilter[];
  automation: {
    enabled: boolean;
    onEnterRealm: string[];
    onPartyChange: string;
    idle: { enabled: boolean; afterSeconds: number; command: string };
    pacing: { window: number; minGapMs: number; ackTimeoutMs: number };
    walk: { stepTimeoutMs: number; clearAfterSeconds: number } & LoopChoices;
    /** The options file's answer is a plain yes or no: there is nothing above it. */
    hangUp: Omit<ProfileDraft['hangUp'], 'penalties'> & { penalties: boolean };
    retreat: ProfileDraft['retreat'];
    fleeGoto: ProfileDraft['fleeGoto'];
    leaveHarm: ProfileDraft['leaveHarm'];
    pvp: ProfileDraft['pvp'];
    combat: ProfileDraft['combat'];
    party: ProfileDraft['party'];
    health: ProfileDraft['health'];
    movement: ProfileDraft['movement'];
    hunting: ProfileDraft['hunting'];
    train: ProfileDraft['train'];
    quests: ProfileDraft['quests'];
    gear: ProfileDraft['gear'];
    spells: {
      /** Derive the round spell and the cures from the book. See `SpellsConfig`. */
      autoChoose: boolean;
      attack: string;
      areaAttack: string;
      areaMinMobs: number;
      areaMinMana: number;
      areaPrecast: string;
      attackFallback: string;
      attackCasts: number;
      attackMinMana: number;
      fallbackCasts: number;
      fallbackMinMana: number;
      attackThird: string;
      thirdCasts: number;
      thirdMinMana: number;
      areaCasts: number;
      drain: string;
      areaDrain: string;
      drainBelow: number;
      drainTo: number;
      heal: string;
      healPartyWith: string;
      healBelow: number;
      healBelowInCombat: number;
      healTo: number;
      healParty: boolean;
      /** Derive the heal, single or party-wide, from the book. See `SpellsConfig`. */
      autoChooseHeal: boolean;
      minMana: number;
      healMinMana: number;
      healMinManaInCombat: number;
      cures: CuresDraft;
      blessings: BlessingDraft[];
      notifyPartyOnWearOff: boolean;
      autoBless: boolean;
      /** Keep up the self blessings that pay for the hunt. See `SpellsConfig`. */
      autoChooseBlessings: boolean;
      /** Keep up the book's armour spells. See `SpellsConfig`. */
      armourSpells: boolean;
      invokeItems: boolean;
      invokeWith: string[];
    } & SpellWeights &
      CastOrderSettings;
    loot: ProfileDraft['loot'];
    drop: ProfileDraft['drop'];
    outgrown: ProfileDraft['outgrown'];
    search: ProfileDraft['search'];
    banking: ProfileDraft['banking'];
    supplies: ProfileDraft['supplies'];
    remotes: ProfileDraft['remotes'];
    afk: ProfileDraft['afk'];
    talk: ProfileDraft['talk'];
    statline: ProfileDraft['statline'];
    asks: ProfileDraft['asks'];
    aliases: ProfileDraft['aliases'];
  };
  /** The loops every character may walk: `global/loops/`. */
  loops: Loop[];
  /** `keys:`, MegaMUD's macros, as the file writes them. See `shared/keys.ts`. */
  keys: StatedPair[];
  /** `extensions:`, each installed extension on or off by name; absent is on. */
  extensions: ExtensionSwitches;
}

/** One vital's two thresholds, as fractions of maximum. */
export interface VitalDraft {
  caution: number;
  critical: number;
}

/**
 * Where a character plays: a name from `servers:`, or an address spelled out.
 *
 * Both are allowed because both are in the file format already, and a screen
 * that only offered saved servers would make the first character impossible to
 * create.
 */
export type ServerChoice =
  | { kind: 'saved'; name: string }
  | { kind: 'inline'; host: string; port: number; encoding: StreamEncoding };

/**
 * What a person fills in about a character.
 *
 * Deliberately *not* the whole profile file. A profile is a sparse overlay and
 * may carry an `automation:` or `ui:` block that this screen knows nothing
 * about; writing a draft must leave those alone rather than replacing the file
 * with the fields a form happened to have. Editing YAML is what YAML is good
 * at, and the screen exists for the parts it is not.
 */
/** One curative spell per affliction the client can see; blank casts nothing. */
export type CuresDraft = Record<Cure, string>;

/** A blessing kept up by events with a clock behind it; see `BlessingConfig`. */
export interface BlessingDraft {
  /** The row's identity as well as what is cast; see `BlessingConfig.spell`. */
  spell: string;
  target: BlessingTarget;
  minMana: number;
  inCombat: boolean;
  whileResting: boolean;
  /** Party rows only, as in the config; a self row carries none. */
  fallbackSeconds?: number;
  /** Self rows only; see `BlessingConfig.until`. */
  until?: CastUntil;
  /** Self rows only; see `BlessingConfig.belowHealth`. */
  belowHealth?: number;
}

/** A character's SSH login as the form has it. A secret nobody touched is null; blank takes it away. */
export interface SshDraft {
  login: SshLoginKind;
  username: string;
  password: string | null;
  passphrase: string | null;
  /** The private key's own text, as pasted or read from a file. */
  key: string | null;
}

/** Well over an RSA key of 16,384 bits, which is 12.7 KB. */
const SSH_KEY_MOST = 64_000;

/** Whether a file's text is a size a private key is. The form says so for one that is not. */
export function isSshKeySized(text: string): boolean {
  return text.trim().length > 0 && text.length <= SSH_KEY_MOST;
}

function asSshDraft(value: unknown): SshDraft {
  const raw = isRecord(value) ? value : {};
  const typed = (key: string): string | null => (typeof raw[key] === 'string' ? raw[key] : null);
  const key = typed('key');
  return {
    login: oneOf(raw['login'], SSH_LOGINS, 'password'),
    username: text(raw['username']),
    password: typed('password'),
    passphrase: typed('passphrase'),
    // Blank takes the key away; one cut short would put a broken key over a working one.
    key: key === '' || (key !== null && isSshKeySized(key)) ? key : null
  };
}

export interface ProfileDraft {
  /** Display name. The file name is the id and is passed separately. */
  name: string;
  server: ServerChoice;
  username: string;
  /**
   * Only meaningful when `changePassword` is true.
   *
   * A settings screen is never *told* the current password — one that has
   * crossed to a renderer can reach a devtools snapshot, a crash report or a
   * screenshot — so a blank field cannot mean "no password", only "I did not
   * touch this". The flag is what separates the two, rather than leaving the
   * client to guess which a blank field meant.
   */
  password: string;
  changePassword: boolean;
  ssh: SshDraft;
  autoConnect: boolean;
  /**
   * Dial this character again when a connection is **lost**.
   *
   * On unless the file says otherwise, unlike every other boolean here and
   * unlike `autoConnect` above it: that one opens a connection nobody asked
   * for, this one puts back the one somebody had. See `Profile.autoReconnect`.
   */
  autoReconnect: boolean;
  /** Answer the login menus; on unless the file's `login.enabled` says no. */
  autoLogin: boolean;
  /** Learn what the player types on the way in; on unless the file's `login.learn` says no. */
  learnLogin: boolean;
  /** Ask before logging in at this many lives left or fewer. See `Profile.lowLives`. */
  lowLives: number;
  /** Failed dials in a row before reconnecting stops; 0 never. See `Profile.reconnectTries`. */
  reconnectTries: number;
  accent: ProfileAccent;
  /**
   * This character's own theme, or '' to follow the options file.
   *
   * Written as `ui.theme` in the profile, which is the same sparse overlay
   * every other per-character setting uses — so nothing new is resolved,
   * only stated somewhere a form can reach.
   */
  theme: ThemePreference | '';
  /**
   * This character's own menu script, when it needs one.
   *
   * Empty means "use the server's", which is the ordinary case — the script is
   * a property of the BBS. A character states its own only to differ from the
   * others on that BBS, which in practice means a different character slot.
   */
  login: LoginStepDraft[];
  /** This character's own locate word; null leaves it to the realm. See `Profile.locate`. */
  locate: LocateWord | null;
  /**
   * Hanging up to escape — see `HangUpConfig`, and read it before turning this
   * on. On this server family a panic disconnect is one of the more reliable
   * ways to die.
   */
  hangUp: {
    enabled: boolean;
    belowHealth: number;
    /** This character's own answer; null leaves it to the realm, then the options file. */
    penalties: boolean | null;
    onPlayerInRoom: boolean;
    whenNaked: boolean;
    nakedMargin: number;
    afterRunSeconds: number;
  };
  /** Running away — the escape that works, and the one to offer first. */
  retreat: {
    enabled: boolean;
    belowHealth: number;
    /** MegaMUD's `ManaRun%`: also run below this fraction of maximum mana. 0 never. */
    belowMana: number;
    whenOutnumbered: number;
    strategy: RetreatStrategy;
    safeHavenRoom: string;
  };
  /** The teleport below the retreat; an empty `command` follows the realm. See `FleeGotoConfig`. */
  fleeGoto: {
    enabled: boolean;
    belowHealth: number;
    command: string;
    resume: boolean;
    inParty: boolean;
  };
  /** Stepping out of a room that takes health every tick. See `LeaveHarmConfig`. */
  leaveHarm: { enabled: boolean };
  /** What to do the moment a player opens on this character — `automation.safety.pvp`. */
  pvp: { notifyGang: boolean; action: PvpAction };
  /**
   * Fighting on the character's behalf — see `CombatConfig`.
   *
   * Here rather than in `automation.rules` for the reason stated there: the
   * question in the middle of it, *is the thing in front of me going to attack
   * me and is it a person*, is not one a guard expression can ask. What is left
   * is a handful of switches, two thresholds and three word lists — which is
   * exactly the shape this screen exists for and exactly what YAML is worst at.
   *
   * The lists are one text field each in the form and arrive here already
   * split; `normalizeCombat` keys them the way the wire spells a monster.
   */
  combat: {
    attack: string;
    opener: string;
    /** Hide, or sneak while moving, between fights so the opener lands. See `CombatConfig`. */
    hideForOpener: boolean;
    /** The weapon for a monster row that smashes and names none. See `CombatConfig`. */
    smashWeapon: string;
    engage: EngagePolicy;
    retaliate: boolean;
    /** Leave alone a monster a stranger is already fighting. See `CombatConfig`. */
    politeAttacks: boolean;
    maxMobs: number;
    refreshRounds: number;
    /** The player's own rules for the realm's monsters. See `CombatConfig`. */
    mobRules: MobRule[];
    maxTargetHealth: number;
    minMobs: number;
    maxMonsterExperience: number;
  } & CombatChoices;
  /**
   * The three blocks a rule cannot hold, in MegaMUD's own tabs.
   *
   * Shaped exactly like the config they patch, because they *are* what gets
   * written: `SettingsEditor` sets the block whole when it differs from the
   * shipped default and deletes it when it does not, so a character that has
   * never been near this screen keeps a file with none of them in it.
   */
  /** Following somebody — `automation.party`. Off, and why, in `PartyConfig`. */
  party: PartyConfig;
  health: {
    restBelow: number;
    restTo: number;
    /** Rest next door to a lair rather than in it. See `HealthConfig`. */
    restNextDoor: boolean;
    restNextDoorMinutes: number;
    restBeforeTraps: number;
    restBelowMana: number;
    restToMana: number;
    /** Rest for mana with `med`, and meditate before resting. See `HealthConfig`. */
    useMeditate: boolean;
    meditateFirst: boolean;
    /** The spell cast before a rest. See `HealthConfig.restSpell`. */
    restSpell: string;
    /** The *use this when that* rules. See `PotionRule`. */
    potions: PotionRule[];
    /** The realm's own half of those rules. See `HealthConfig.useWards`. */
    useWards: boolean;
  };
  movement: {
    openDoors: boolean;
    openTries: number;
    pickLocks: boolean;
    pickTries: number;
    bashDoors: boolean;
    bashTries: number;
    sneak: boolean;
    runBetweenRounds: boolean;
    provideLight: boolean;
    lightDimRooms: boolean;
    extinguishInLight: boolean;
    buyLight: boolean;
    /** Go back for the kit after a death. See `MovementConfig`. */
    recoverGear: boolean;
    /** How many journeys in a row may fail before it stops. 0 never gives up. */
    recoverGearTries: number;
    /** Stop once this many lives are left. 0 never stops. */
    recoverGearFloor: number;
    /** The gear back on after `recover corpse`. See `MovementConfig`. */
    reequipOnRecover: boolean;
    /** Hours the saved gear is held, from the first command typed after a death. See `MovementConfig`. */
    gearLockHours: number;
    /** The death pile picked back up. See `MovementConfig`. */
    takeDeathPile: boolean;
    /** Conditions as waits, inverted: off waits the condition out. See `MovementConfig`. */
    walkWhileBlind: boolean;
    walkWhilePoisoned: boolean;
    walkWhileConfused: boolean;
    /** Bend down for a key an exit here needs. See `MovementConfig`. */
    collectKeys: boolean;
  } & MovementChoices;
  /**
   * Going hunting on its own — `automation.hunting`. See
   * `HuntingAutomationConfig`.
   */
  hunting: HuntingAutomationConfig;
  /** Spending character points on the stat screen — `automation.train`. See `TrainConfig`. */
  train: TrainConfig;
  /** Running a quest's plan — `automation.quests`. See `QuestsConfig`. */
  quests: QuestsConfig;
  /** Which kit to be in, and when — `automation.gear`. See `GearConfig`. */
  gear: GearConfig;
  /*
   * The four blocks below are a character's as much as the ones above it
   * (todo 03, 2026-09-12). They were on the Global draft alone, typed inline,
   * so a character could state them in its own file — `resolveProfile`
   * overlays whatever `automation:` a profile holds — and no screen could
   * write one and no form could show it. Two characters sharing a realm want
   * different answers here more than almost anywhere else: one hunts and one
   * hauls.
   */
  /** What to pick up, unasked — `automation.loot`. See `LootConfig`. */
  loot: {
    coins: boolean;
    coinKinds: Denomination[];
    discardKinds: Denomination[];
    items: string[];
    minPrice: number;
    maxEncumbrance: number;
    upgrades: boolean;
    gearWeights: GearWeights;
    stopAtGrade: EncumbranceGate;
    convertWith: string;
    convertAt: EncumbranceGate;
  };
  /** What to put back down — `automation.drop`. See `DropConfig`. */
  drop: DropConfig;
  /** Getting rid of outgrown gear — `automation.outgrown`. See `OutgrownConfig`. */
  outgrown: OutgrownConfig;
  /** Looking for what a room did not print — `automation.search`. See `SearchConfig`. */
  search: SearchConfig;
  /** Keeping the pack stocked — `automation.supplies`. See `SuppliesConfig`. */
  supplies: SuppliesConfig;
  /** Banking the purse — `automation.banking`. See `BankingConfig`. */
  banking: {
    autoDeposit: boolean;
    depositThresholdCopper: number;
    keepCopper: number;
    /** The chosen counter's shop row; 0 is whichever one it is standing at. */
    bank: number;
  };
  /**
   * The loops this character walks — `automation.loops`.
   *
   * On the form because a loop is a *list of places* and nothing else: a name
   * and some rooms, with no guard expression and no timing, which is exactly
   * the shape a picker can offer and YAML is only adequate at. The client
   * ships 420 of MegaMUD's own in `resources/loops/megamud.yaml`, and the
   * whole point of the Movement tab holding this is that choosing one should
   * not mean copying forty lines of YAML by hand.
   *
   * **Whole, never a delta.** `overlay` replaces lists rather than merging
   * them, so a profile that states this means *these loops* — which is why
   * `SettingsEditor` writes the key only when the list differs from the one
   * the character would inherit, and deletes it when it does not.
   */
  loops: Loop[];
  spells: {
    /** Derive the round spell and the cures from the book. See `SpellsConfig`. */
    autoChoose: boolean;
    attack: string;
    areaAttack: string;
    areaMinMobs: number;
    areaMinMana: number;
    areaPrecast: string;
    /** See `SpellsConfig`: the fallback once the round spell has no effect, and the per-target cast caps. */
    attackFallback: string;
    attackCasts: number;
    attackMinMana: number;
    fallbackCasts: number;
    fallbackMinMana: number;
    attackThird: string;
    thirdCasts: number;
    thirdMinMana: number;
    areaCasts: number;
    /** See `SpellsConfig`: the drains cast instead while health is low (841). */
    drain: string;
    areaDrain: string;
    drainBelow: number;
    drainTo: number;
    /**
     * The heal, per character.
     *
     * These were on the Global page alone until 2026-09-02, which made the one
     * setting a healer most wants to differ between characters the one that
     * could not: every character on the machine shared a heal spell and a
     * threshold, and the character form had no field to override them with. A
     * setting nobody can reach is one that was never built.
     */
    heal: string;
    healPartyWith: string;
    healBelow: number;
    healBelowInCombat: number;
    healTo: number;
    healParty: boolean;
    /** Derive the heal, single or party-wide, from the book. See `SpellsConfig`. */
    autoChooseHeal: boolean;
    minMana: number;
    healMinMana: number;
    healMinManaInCombat: number;
    cures: CuresDraft;
    blessings: BlessingDraft[];
    notifyPartyOnWearOff: boolean;
    autoBless: boolean;
    /** Keep up the self blessings that pay for the hunt. See `SpellsConfig`. */
    autoChooseBlessings: boolean;
    /** Keep up the book's armour spells. See `SpellsConfig`. */
    armourSpells: boolean;
    invokeItems: boolean;
    /** The items the switch above may use. See `SpellsConfig`. */
    invokeWith: string[];
  } & SpellWeights &
    CastOrderSettings;
  /**
   * Which alerts this character raises — `ui.alerts`, not `automation.*`.
   *
   * In the character form because it is a fact about *this player watching this
   * character*: a healer wants the party channel and a soloing thief does not,
   * and the rail already remembers which cards each of them keeps.
   */
  alerts: {
    /**
     * The player's own rows, tried in order, and the only thing that decides
     * what is alerted — on the card and outside the window alike. See
     * `AlertRule`.
     */
    rules: AlertRule[];
  };
  /**
   * Whether this character answers another player's `@` commands —
   * `automation.remotes`.
   *
   * Per character rather than only globally, because *which* character is
   * reachable is the decision somebody actually makes: a pair run together
   * answering each other, and the one being played by hand left alone. A single
   * global switch would make that impossible to express.
   */
  remotes: RemotesDraft;
  /** `automation.afk` as the form edits it. See `AfkConfig`. */
  afk: { enabled: boolean; afterMinutes: number; reply: string };
  /** `automation.talk` — what this character learns about other people. */
  talk: TalkDraft;
  /** `automation.statline` — whether the client sets the prompt's shape. */
  statline: StatlineDraft;
  /** What the client asks the realm on its own (`automation.asks`). See `AsksConfig`. */
  asks: AsksConfig;
  /**
   * `automation.aliases` as the file writes them, refused entries included so
   * a save keeps them. A character's are its own, added to Global's.
   */
  aliases: StatedPair[];
  /** Its own `keys:` as the file writes them, added to Global's key by key (todo 134). */
  keys: StatedPair[];
  /** `ui.rewrites` — the status line and listings this player designed for this character. */
  rewrites: RewritesUiConfig;
}

/** The `automation.talk` block as a form edits it. */
export interface TalkDraft {
  lookAtPlayers: boolean;
}

/** The `automation.statline` block as a form edits it. */
export interface StatlineDraft {
  control: boolean;
}

/**
 * The `automation.remotes` block as a form edits it.
 *
 * `enabled` is the switch — be reachable at all — `gangpath` is whether the
 * gang's own channel is one of them, and the three below are the gate: what the
 * gang may ask for, what the party may, and what each named person may and may
 * not.
 *
 * **`players` is in the draft even though no settings form edits it.** The
 * Player flyout writes it through its own narrow channel, and `SettingsEditor`
 * replaces the whole `automation.remotes` block on a profile save — so a draft
 * without it would silently delete every per-player permission the moment
 * somebody pressed Save on an unrelated field. That is the shape of bug this
 * codebase already wrote down for a card saving a stale copy of a form it never
 * showed, in the other direction.
 */
export interface RemotesDraft {
  enabled: boolean;
  gangpath: boolean;
  /** Join a party when a leader allowed `@join` invites this character. */
  autoJoin: boolean;
  /** What anybody in this character's gang may ask for. Validated against `REMOTE_NAMES`. */
  gang: RemoteName[];
  /** What anybody who has joined this character's party may ask for. */
  party: RemoteName[];
  /** Per-player grants, carried through untouched. See above. */
  players: Record<string, RemoteGrant>;
  /** The most items one `@get-all` or `@drop-all` takes. See `RemotesConfig`. */
  maxGets: number;
  /** Let `@relog` and `@panic!` through to a grant. See `RemotesConfig`. */
  allowRelogAndPanic: boolean;
}

/** The `automation.remotes` block as the forms draft it, from whatever the window sent. */
function remotesDraft(remotes: Record<string, unknown>): RemotesDraft {
  return {
    enabled: remotes['enabled'] === true,
    gangpath: remotes['gangpath'] === true,
    autoJoin: remotes['autoJoin'] === true,
    gang: remoteNames(remotes['gang']),
    party: remoteNames(remotes['party']),
    players: playerGrants(remotes['players']),
    maxGets: clamp(
      remotes['maxGets'],
      ...REMOTES_RANGES.maxGets,
      DEFAULT_CONFIG.automation.remotes.maxGets
    ),
    // Off unless the window says on: missing is the shipped answer, off.
    allowRelogAndPanic: remotes['allowRelogAndPanic'] === true
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * A port, or null.
 *
 * Refused rather than coerced: a port outside the range is a typo, and quietly
 * dialling 1 or 70000 wastes the fifteen seconds of the connect deadline before
 * saying anything useful.
 */
export function port(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number.parseInt(text(value), 10);
  if (!Number.isInteger(number) || number < 1 || number > 65535) return null;
  return number;
}

function encoding(value: unknown): StreamEncoding | null {
  return ENCODINGS.includes(value as StreamEncoding) ? (value as StreamEncoding) : null;
}

/**
 * A file name a character can safely be stored under.
 *
 * The id is the filename, which is also the session id, the log name, the
 * capture name and the key every remembered UI preference hangs off — so it has
 * to be something a filesystem accepts everywhere and something `grep` finds.
 * Anything that could climb out of the profiles directory is refused outright
 * rather than sanitised, because a sanitised path is one nobody can predict.
 */
export function asProfileId(value: unknown): string | null {
  const read = readProfileId(value);
  return read.ok ? read.id : null;
}

/** Why a file name was refused: left blank, or holding what a file cannot. */
export type ProfileIdFault = 'missing' | 'unsafe';

/** `asProfileId`, saying which fault, so a blank field is not reported as bad characters. */
export function readProfileId(
  value: unknown
): { ok: true; id: string } | { ok: false; fault: ProfileIdFault } {
  const id = text(value).toLowerCase();
  if (id.length === 0) return { ok: false, fault: 'missing' };
  if (id.length > PROFILE_ID_MAX || !/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
    return { ok: false, fault: 'unsafe' };
  }
  return { ok: true, id };
}

/** Longest a character's File Name may be. */
const PROFILE_ID_MAX = 48;

/**
 * The File Name a display name gives, for a new character's field: `fileSlug`'s
 * letters, digits and hyphens, cut to a File Name's length. Empty when the name
 * has no letter or digit; otherwise `readProfileId` accepts it.
 */
export function profileIdFrom(name: string): string {
  if (!/[a-z0-9]/i.test(name)) return '';
  return fileSlug(name).slice(0, PROFILE_ID_MAX).replace(/-+$/, '');
}

export function asServerDraft(value: unknown): ServerDraft | null {
  if (!isRecord(value)) return null;
  const name = text(value['name']);
  const host = text(value['host']);
  if (name.length === 0 || name.length > 64) return null;
  if (host.length === 0 || host.length > 255) return null;
  const number = port(value['port']);
  const stream = encoding(value['encoding']);
  if (number === null || stream === null) return null;
  return {
    name,
    host,
    port: number,
    encoding: stream,
    ssh: asSshServer(value['ssh']),
    login: asLoginSteps(value['login']),
    // Bounded like a character's, and for the same reason: this crossed the
    // IPC boundary, so it is parsed rather than trusted.
    loops: asLoops(value['loops'], LOOP_LIMITS),
    database: text(value['database']).slice(0, 400),
    // Parsed rather than trusted, like the loops: this crossed the IPC
    // boundary. `normalizeMobRules` is the same coercion the config file goes
    // through, so a row means one thing whichever door it arrived at.
    mobRules: normalizeMobRules(value['mobRules']),
    hangPenalties: typeof value['hangPenalties'] === 'boolean' ? value['hangPenalties'] : null,
    lootboxes: value['lootboxes'] === true,
    locate: asLocateWord(value['locate']) ?? DEFAULT_LOCATE,
    coins: asCoinNames(value['coins']),
    fleeGoto: text(value['fleeGoto']).slice(0, 120)
  };
}

/**
 * A menu script from a window.
 *
 * A step with no `when` is dropped rather than refusing the whole save: an
 * editor with a `+` produces a blank row the moment somebody presses it, and
 * refusing the save until every row is filled in would make the button hostile.
 * An empty `send` is kept — it is a bare Enter, which several menus want.
 *
 * `repeat` is carried only when it is exactly `true`, so anything else a window
 * sends reads as the default — which is *once*, the safe half of the choice.
 */
function asLoginSteps(value: unknown): LoginStepDraft[] {
  if (!Array.isArray(value)) return [];
  const steps: LoginStepDraft[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const when = text(entry['when']);
    if (when.length === 0 || when.length > 200) continue;
    steps.push({
      when,
      send: text(entry['send']).slice(0, 200),
      ...(entry['repeat'] === true ? { repeat: true } : {})
    });
  }
  return steps;
}

function asServerChoice(value: unknown): ServerChoice | null {
  if (!isRecord(value)) return null;
  if (value['kind'] === 'saved') {
    const name = text(value['name']);
    return name.length > 0 && name.length <= 64 ? { kind: 'saved', name } : null;
  }
  if (value['kind'] === 'inline') {
    const host = text(value['host']);
    const number = port(value['port']);
    const stream = encoding(value['encoding']);
    if (host.length === 0 || host.length > 255 || number === null || stream === null) return null;
    return { kind: 'inline', host, port: number, encoding: stream };
  }
  return null;
}

export function asProfileDraft(value: unknown): ProfileDraft | null {
  if (!isRecord(value)) return null;
  const server = asServerChoice(value['server']);
  // Rule 2 of `profiles.ts`: a profile that cannot name a server is not a
  // profile. Refusing it here is what stops the screen creating one.
  if (server === null) return null;

  const name = text(value['name']);
  if (name.length > 64) return null;

  const accent = value['accent'];

  const hangUp = isRecord(value['hangUp']) ? value['hangUp'] : {};
  const retreat = isRecord(value['retreat']) ? value['retreat'] : {};
  const fleeGoto = isRecord(value['fleeGoto']) ? value['fleeGoto'] : {};
  const leaveHarm = isRecord(value['leaveHarm']) ? value['leaveHarm'] : {};
  const pvp = isRecord(value['pvp']) ? value['pvp'] : {};
  const combat = isRecord(value['combat']) ? value['combat'] : {};
  const health = isRecord(value['health']) ? value['health'] : {};
  const party = isRecord(value['party']) ? value['party'] : {};
  const movement = isRecord(value['movement']) ? value['movement'] : {};
  const spells = isRecord(value['spells']) ? value['spells'] : {};
  const loot = isRecord(value['loot']) ? value['loot'] : {};
  const drop = isRecord(value['drop']) ? value['drop'] : {};
  const outgrown = isRecord(value['outgrown']) ? value['outgrown'] : {};
  const search = isRecord(value['search']) ? value['search'] : {};
  const banking = isRecord(value['banking']) ? value['banking'] : {};
  const alerts = isRecord(value['alerts']) ? value['alerts'] : {};
  const remotes = isRecord(value['remotes']) ? value['remotes'] : {};
  const afk = isRecord(value['afk']) ? value['afk'] : {};

  return {
    name,
    server,
    // Not trimmed to a maximum: a password is the user's, and truncating one
    // silently is how an account becomes unreachable from the client that did
    // it. Passed through as typed.
    username: text(value['username']),
    password: typeof value['password'] === 'string' ? value['password'] : '',
    changePassword: value['changePassword'] === true,
    ssh: asSshDraft(value['ssh']),
    autoConnect: value['autoConnect'] === true,
    // `!== false`: on unless it was turned off. See the field.
    autoReconnect: value['autoReconnect'] !== false,
    autoLogin: value['autoLogin'] !== false,
    learnLogin: value['learnLogin'] !== false,
    lowLives: asLowLives(value['lowLives']),
    reconnectTries: asReconnectTries(value['reconnectTries']),
    accent: PROFILE_ACCENTS.includes(accent as ProfileAccent)
      ? (accent as ProfileAccent)
      : PROFILE_ACCENTS[0],
    theme: isThemePreference(value['theme']) ? value['theme'] : '',
    login: asLoginSteps(value['login']),
    locate: asLocateWord(value['locate']),
    hangUp: {
      enabled: hangUp['enabled'] === true,
      // Clamped rather than refused: a fraction outside the range is a slider
      // that got dragged, not a decision, and refusing the whole save over it
      // would lose everything else on the form.
      belowHealth: Math.min(1, Math.max(0, Number(hangUp['belowHealth']) || 0)),
      penalties: typeof hangUp['penalties'] === 'boolean' ? hangUp['penalties'] : null,
      onPlayerInRoom: hangUp['onPlayerInRoom'] === true,
      // On unless turned off, as shipped: it always ran.
      whenNaked: hangUp['whenNaked'] !== false,
      nakedMargin: fraction(hangUp['nakedMargin'], DEFAULT_SAFETY.hangUp.nakedMargin),
      afterRunSeconds: int(
        hangUp['afterRunSeconds'],
        DEFAULT_SAFETY.hangUp.afterRunSeconds,
        ...HANG_UP_RANGES.afterRunSeconds
      )
    },
    retreat: {
      enabled: retreat['enabled'] === true,
      belowHealth: Math.min(1, Math.max(0, Number(retreat['belowHealth']) || 0)),
      belowMana: Math.min(1, Math.max(0, Number(retreat['belowMana']) || 0)),
      whenOutnumbered: Math.min(
        20,
        Math.max(0, Math.trunc(Number(retreat['whenOutnumbered']) || 0))
      ),
      strategy: asRetreatStrategy(retreat['strategy']),
      safeHavenRoom: text(retreat['safeHavenRoom']).slice(0, 80)
    },
    fleeGoto: {
      enabled: fleeGoto['enabled'] === true,
      belowHealth: unit(fleeGoto['belowHealth']),
      command: text(fleeGoto['command']).slice(0, 120),
      resume: fleeGoto['resume'] !== false,
      inParty: fleeGoto['inParty'] !== false
    },
    leaveHarm: { enabled: leaveHarm['enabled'] === true },
    pvp: {
      notifyGang: pvp['notifyGang'] === true,
      action: oneOf<PvpAction>(pvp['action'], PVP_ACTIONS, 'none')
    },
    combat: {
      // Blank chooses the attack and the opener (`FightWords`, todo 47).
      attack: word(combat['attack']),
      opener: word(combat['opener']),
      // Off unless said: it spends a command per fight.
      hideForOpener: combat['hideForOpener'] === true,
      smashWeapon: text(combat['smashWeapon']),
      engage: engagePolicy(combat['engage']),
      // The one boolean here that defaults *on*, because it is the one that
      // cannot start a fight: something is already swinging. See `CombatConfig`.
      retaliate: combat['retaliate'] !== false,
      // Defaults off, which is MegaMUD's own `PoliteAttacks=0`: a blank field
      // must not silently make a character stand aside.
      politeAttacks: combat['politeAttacks'] === true,
      maxMobs: Math.min(20, Math.max(0, Math.trunc(Number(combat['maxMobs']) || 0))),
      // Capped low: every round is a fraction of a second, so a client asked to
      // look every round would spend most of a fight looking.
      refreshRounds: Math.min(20, Math.max(0, Math.trunc(Number(combat['refreshRounds']) || 0))),
      mobRules: normalizeMobRules(combat['mobRules']),
      maxTargetHealth: Math.max(0, Math.round(Number(combat['maxTargetHealth']) || 0)),
      minMobs: Math.max(0, Math.min(99, Math.round(Number(combat['minMobs']) || 0))),
      maxMonsterExperience: Math.max(0, Math.round(Number(combat['maxMonsterExperience']) || 0)),
      ...combatChoices(combat)
    },
    /*
     * Every threshold is a fraction and every one is clamped here as well as in
     * `normalizeConfig`, because this is the *boundary*: a payload that reached
     * the network is parsed, not trusted, and the value on the other end of it
     * is a number a form put in a string.
     */
    party: {
      assistLeader: party['assistLeader'] === true,
      defendParty: party['defendParty'] === true,
      attackLast: party['attackLast'] === true,
      attackReverse: party['attackReverse'] === true,
      restWithLeader: party['restWithLeader'] === true,
      askForHealBelow: unit(party['askForHealBelow']),
      waitBelow: unit(party['waitBelow']),
      waitMinutes: clamp(
        party['waitMinutes'],
        ...PARTY_RANGES.waitMinutes,
        DEFAULT_CONFIG.automation.party.waitMinutes
      ),
      ignoreWait: party['ignoreWait'] === true,
      sneakWaitMs: clamp(
        party['sneakWaitMs'],
        ...PARTY_RANGES.sneakWaitMs,
        DEFAULT_CONFIG.automation.party.sneakWaitMs
      ),
      // On unless said off, as it ships.
      manageParty: party['manageParty'] !== false,
      ignoreParty: party['ignoreParty'] === true,
      // On unless said off, as it ships.
      sayPanic: party['sayPanic'] !== false,
      // On unless said off: it is what the client has always done.
      askHealth: party['askHealth'] !== false,
      parSeconds: clamp(
        party['parSeconds'],
        ...PARTY_RANGES.parSeconds,
        DEFAULT_CONFIG.automation.party.parSeconds
      ),
      // On unless said off, as the template ships it.
      parWhenCleared: party['parWhenCleared'] !== false,
      parAfterRound: party['parAfterRound'] === true,
      parEveryRounds: clamp(
        party['parEveryRounds'],
        ...PARTY_RANGES.parEveryRounds,
        DEFAULT_CONFIG.automation.party.parEveryRounds
      ),
      relayPortals:
        typeof party['relayPortals'] === 'boolean'
          ? party['relayPortals']
          : DEFAULT_CONFIG.automation.party.relayPortals,
      regroupMinutes: clamp(
        party['regroupMinutes'],
        ...PARTY_RANGES.regroupMinutes,
        DEFAULT_CONFIG.automation.party.regroupMinutes
      ),
      comebackRooms: clamp(
        party['comebackRooms'],
        ...PARTY_RANGES.comebackRooms,
        DEFAULT_CONFIG.automation.party.comebackRooms
      ),
      fetchMinutes: clamp(
        party['fetchMinutes'],
        ...PARTY_RANGES.fetchMinutes,
        DEFAULT_CONFIG.automation.party.fetchMinutes
      ),
      reinviteMinutes: clamp(
        party['reinviteMinutes'],
        ...PARTY_RANGES.reinviteMinutes,
        DEFAULT_CONFIG.automation.party.reinviteMinutes
      ),
      helpWithDoors: party['helpWithDoors'] === true,
      rank: oneOf(party['rank'], PARTY_RANK_CHOICES, DEFAULT_CONFIG.automation.party.rank),
      parAtLoss: unit(party['parAtLoss'], DEFAULT_CONFIG.automation.party.parAtLoss)
    },
    health: {
      /*
       * The shipped pair when a payload omits them, rather than 0.
       *
       * These two carry the loop's health hold since the pairs were folded
       * together, and the rule that made `loopPauseBelow` default this way
       * came with them: a missing key must not turn the hold off, which 0
       * would do, and a form that failed to send a field would silently set a
       * lap marching at any health at all.
       */
      restBelow: unit(health['restBelow'], DEFAULT_CONFIG.automation.health.restBelow),
      restTo: unit(health['restTo'], DEFAULT_CONFIG.automation.health.restTo),
      // On unless said off: a blank field must not sit a character down in a lair.
      restNextDoor: health['restNextDoor'] !== false,
      restNextDoorMinutes: restNextDoorMinutesOf(health['restNextDoorMinutes']),
      restBeforeTraps: unit(
        health['restBeforeTraps'],
        DEFAULT_CONFIG.automation.health.restBeforeTraps
      ),
      restBelowMana: unit(health['restBelowMana']),
      restToMana: unit(health['restToMana']),
      useMeditate: health['useMeditate'] !== false,
      meditateFirst: health['meditateFirst'] === true,
      restSpell: typeof health['restSpell'] === 'string' ? health['restSpell'].trim() : '',
      /*
       * The rules, parsed at the boundary like everything else here: a row
       * with no name is dropped (a rule naming nothing fires on nothing), a
       * `when` the table does not know is dropped — the closed union's runtime
       * half — and a verb that is neither reads as `drink`. Bounded, because
       * this crossed the network.
       */
      potions: Array.isArray(health['potions'])
        ? health['potions'].slice(0, 32).flatMap((entry): PotionRule[] => {
            if (typeof entry !== 'object' || entry === null) return [];
            const row = entry as Record<string, unknown>;
            const name = text(row['name']).slice(0, 60).trim();
            if (name.length === 0) return [];
            const when = text(row['when']).trim() as PotionWhen;
            if (!POTION_WHENS.includes(when)) return [];
            const verb = text(row['verb']).trim();
            return [
              {
                name,
                when,
                below: Math.min(1, Math.max(0, Number(row['below']) || 0)),
                verb: verb === 'use' ? 'use' : 'drink'
              }
            ];
          })
        : [],
      // On by default, so an omitted field is the shipped answer rather
      // than off — `collectKeys`' reading below, for its reason.
      useWards:
        health['useWards'] === undefined
          ? DEFAULT_CONFIG.automation.health.useWards
          : health['useWards'] === true
    },
    movement: {
      openDoors: movement['openDoors'] === true,
      openTries: Math.min(3, Math.max(0, Math.trunc(Number(movement['openTries']) || 0))),
      // Ten rather than three: unlike `open`, forcing is a roll rather than an
      // answer — `captures/002` needed three picks and `captures/005` two
      // bashes — so a budget capped at the opener's would refuse the attempts
      // the captures show actually working.
      pickLocks: movement['pickLocks'] !== false,
      pickTries: Math.min(10, Math.max(0, Math.trunc(Number(movement['pickTries']) || 0))),
      bashDoors: movement['bashDoors'] === true,
      bashTries: Math.min(10, Math.max(0, Math.trunc(Number(movement['bashTries']) || 0))),
      sneak: movement['sneak'] === true,
      runBetweenRounds: movement['runBetweenRounds'] !== false,
      provideLight: movement['provideLight'] === true,
      // Off by default, MegaMUD's own: a blank field waits the condition out.
      walkWhileBlind: movement['walkWhileBlind'] === true,
      walkWhilePoisoned: movement['walkWhilePoisoned'] === true,
      walkWhileConfused: movement['walkWhileConfused'] === true,
      lightDimRooms: movement['lightDimRooms'] === true,
      extinguishInLight: movement['extinguishInLight'] === true,
      // On unless it was turned off, as shipped. See the field.
      buyLight: movement['buyLight'] !== false,
      // Off unless said: it walks the character back to where it died.
      recoverGear: movement['recoverGear'] === true,
      // Bounded low: a recovery that has failed five times will not work on
      // the sixth, and the figures are lives on the other end of it.
      recoverGearTries: Math.min(
        20,
        Math.max(0, Math.trunc(Number(movement['recoverGearTries']) || 0))
      ),
      recoverGearFloor: Math.min(
        99,
        Math.max(0, Math.trunc(Number(movement['recoverGearFloor']) || 0))
      ),
      // On unless it was turned off, as shipped, on `collectKeys`' rule below.
      reequipOnRecover: movement['reequipOnRecover'] !== false,
      // The shipped hours when absent: a form that dropped it must not end the hold.
      gearLockHours: clamp(
        movement['gearLockHours'],
        0,
        48,
        DEFAULT_CONFIG.automation.movement.gearLockHours
      ),
      // On unless it was turned off, as `reequipOnRecover` is.
      takeDeathPile: movement['takeDeathPile'] !== false,
      // The shipped default when the payload omits it, on the health block's
      // rule above: this one is on by default, and a form that failed to send
      // the field would silently switch it off.
      collectKeys:
        movement['collectKeys'] === undefined
          ? DEFAULT_CONFIG.automation.movement.collectKeys
          : movement['collectKeys'] === true,
      // Todo 118's figures, read as the file reads them: a missing one is the shipped figure.
      ...movementChoices(movement)
    },
    hunting: normalizeHuntingAutomation(value['hunting']),
    // The options file's own reading: a figure is a whole number, 0 to 999.
    train: normalizeTrain(value['train']),
    quests: normalizeQuests(value['quests']),
    // Parsed by the config's own reader: the set list is a closed union and a
    // bounded list, and one reading of it is what keeps the form and the file
    // agreeing about a row nobody can save.
    gear: normalizeGear(value['gear']),
    loot: {
      coins: loot['coins'] === true,
      coinKinds: Array.isArray(loot['coinKinds'])
        ? DENOMINATIONS.filter((name) => (loot['coinKinds'] as unknown[]).includes(name))
        : [...DENOMINATIONS],
      // Exclusive with the list above, and the same way round `normalizeLoot`
      // resolves it: an ambiguous file keeps its coins rather than sheds them.
      discardKinds: Array.isArray(loot['discardKinds'])
        ? DENOMINATIONS.filter(
            (name) =>
              (loot['discardKinds'] as unknown[]).includes(name) &&
              !(
                Array.isArray(loot['coinKinds']) ? (loot['coinKinds'] as unknown[]) : DENOMINATIONS
              ).includes(name)
          )
        : [],
      stopAtGrade: asGate(loot['stopAtGrade']),
      convertWith: text(loot['convertWith']).slice(0, 40),
      convertAt: asGate(loot['convertAt']),
      items: words(loot['items'], 32),
      minPrice: Math.max(0, Math.round(Number(loot['minPrice']) || 0)),
      maxEncumbrance: Math.max(0, Math.round(Number(loot['maxEncumbrance']) || 0)),
      upgrades:
        typeof loot['upgrades'] === 'boolean'
          ? loot['upgrades']
          : DEFAULT_CONFIG.automation.loot.upgrades,
      gearWeights: asGearWeights(loot['gearWeights'], DEFAULT_CONFIG.automation.loot.gearWeights)
    },
    drop: {
      enabled: drop['enabled'] === true,
      items: words(drop['items'], 32),
      whenEncumbered: drop['whenEncumbered'] === true,
      worthless: drop['worthless'] === true,
      // On unless said off, as shipped: a form that dropped it must not throw a quest item away.
      keepQuestItems:
        typeof drop['keepQuestItems'] === 'boolean'
          ? drop['keepQuestItems']
          : DEFAULT_DROP.keepQuestItems,
      raftToSneak: drop['raftToSneak'] === true,
      raftBeforeLoop: drop['raftBeforeLoop'] === true
    },
    outgrown: {
      enabled: outgrown['enabled'] === true,
      ganghouseRoom: text(outgrown['ganghouseRoom']).slice(0, 80),
      ...outgrownChoices(outgrown)
    },
    search: {
      enabled: search['enabled'] === true,
      // Floored at one for the reason `normalizeSearch` states: `enabled` is
      // what turns it off, and "on, zero searches" is a switch somebody flips
      // and then waits to see work.
      tries: clamp(search['tries'], 1, 5, 1),
      ...areaBounds(search)
    },
    banking: {
      autoDeposit: banking['autoDeposit'] === true,
      depositThresholdCopper: Math.max(
        0,
        Math.min(1_000_000_000, Math.round(Number(banking['depositThresholdCopper']) || 0))
      ),
      keepCopper: Math.max(
        0,
        Math.min(1_000_000_000, Math.round(Number(banking['keepCopper']) || 0))
      ),
      bank: Math.max(0, Math.min(1_000_000, Math.round(Number(banking['bank']) || 0)))
    },
    // The options file's own reading, nameless rows dropped as a potion's are.
    supplies: normalizeSupplies(value['supplies']),
    /*
     * Parsed by the same function the options file goes through, so a loop
     * chosen on the screen and a loop typed into YAML cannot mean different
     * things — and bounded, because this one crossed the wire. The caps are
     * far above any loop anybody walks (MegaMUD's longest of 420 is under
     * forty stops); they exist so a window bug cannot write an unbounded file.
     */
    loops: asLoops(value['loops'], LOOP_LIMITS),
    spells: {
      // Off unless said: it spends mana on a reading the player did not type.
      autoChoose: spells['autoChoose'] === true,
      // The whole name, unlike a command word: the server matches a spell on a
      // prefix, so `ice` would cast whatever begins with it.
      attack: typeof spells['attack'] === 'string' ? spells['attack'].trim().slice(0, 40) : '',
      areaAttack:
        typeof spells['areaAttack'] === 'string' ? spells['areaAttack'].trim().slice(0, 40) : '',
      areaMinMobs: Math.max(1, Math.min(99, Math.round(Number(spells['areaMinMobs']) || 3))),
      areaMinMana: unit(spells['areaMinMana']),
      areaPrecast: text(spells['areaPrecast']).slice(0, 40),
      attackFallback:
        typeof spells['attackFallback'] === 'string'
          ? spells['attackFallback'].trim().slice(0, 40)
          : '',
      // 0 is no limit, so a missing or unreadable figure is the unlimited one.
      attackCasts: casts(spells['attackCasts']),
      attackMinMana: unit(spells['attackMinMana']),
      fallbackCasts: casts(spells['fallbackCasts']),
      fallbackMinMana: unit(spells['fallbackMinMana']),
      attackThird: text(spells['attackThird']).slice(0, 40),
      thirdCasts: casts(spells['thirdCasts']),
      thirdMinMana: unit(spells['thirdMinMana']),
      areaCasts: casts(spells['areaCasts']),
      drain: text(spells['drain']).slice(0, 40),
      areaDrain: text(spells['areaDrain']).slice(0, 40),
      drainBelow: unit(spells['drainBelow']),
      drainTo: unit(spells['drainTo']),
      heal: typeof spells['heal'] === 'string' ? spells['heal'].trim().slice(0, 40) : '',
      healPartyWith:
        typeof spells['healPartyWith'] === 'string'
          ? spells['healPartyWith'].trim().slice(0, 40)
          : '',
      healBelow: unit(spells['healBelow']),
      healBelowInCombat: unit(spells['healBelowInCombat']),
      healTo: unit(spells['healTo']),
      healParty: spells['healParty'] === true,
      autoChooseHeal: spells['autoChooseHeal'] === true,
      minMana: unit(spells['minMana']),
      healMinMana: unit(spells['healMinMana']),
      healMinManaInCombat: unit(spells['healMinManaInCombat']),
      cures: asCures(spells['cures']),
      blessings: asBlessings(spells['blessings']),
      notifyPartyOnWearOff: spells['notifyPartyOnWearOff'] === true,
      // `!== false`: on unless it was turned off. See the field.
      autoBless: spells['autoBless'] !== false,
      autoChooseBlessings: spells['autoChooseBlessings'] === true,
      armourSpells: spells['armourSpells'] !== false,
      invokeItems: spells['invokeItems'] === true,
      invokeWith: words(spells['invokeWith'], 32),
      ...spellWeights(spells),
      ...castOrderSettings(spells)
    },
    alerts: {
      /*
       * The player's own rows, parsed at the boundary like everything else
       * here (todo 29). A row whose `on` the client does not know is dropped
       * rather than defaulted — the closed union's runtime half, and
       * defaulting it would turn a misspelling into a row acting on something
       * nobody named.
       */
      rules: Array.isArray(alerts['rules'])
        ? alerts['rules'].slice(0, 64).flatMap((entry): AlertRule[] => {
            if (!isRecord(entry)) return [];
            const on = text(entry['on']).trim().toLowerCase();
            if (!isAlertEvent(on)) return [];
            const notify = entry['notify'] === true;
            const level = text(entry['level']).trim();
            return [
              {
                on: on as AlertRule['on'],
                enabled: entry['enabled'] !== false,
                level: SEVERITIES.includes(level as Severity) ? (level as Severity) : null,
                alert: entry['alert'] !== false,
                notify,
                // Meaningless with `notify` off, so it goes with it.
                whileFocused: notify && entry['whileFocused'] === true,
                onlyAway: notify && entry['onlyAway'] === true,
                sound: entry['alert'] !== false && entry['sound'] === true,
                side: text(entry['side']).trim() === 'above' ? 'above' : 'below',
                value: Math.max(0, Number(entry['value']) || 0),
                percent: entry['percent'] !== false,
                name: text(entry['name']).slice(0, 60).trim(),
                quietSeconds: Math.max(
                  0,
                  Math.round(Number(entry['quietSeconds'] ?? DEFAULT_ALERT_DEBOUNCE_SECONDS) || 0)
                )
              }
            ];
          })
        : []
    },
    afk: {
      enabled: afk['enabled'] === true,
      afterMinutes: Math.max(1, Math.min(1440, Math.round(Number(afk['afterMinutes']) || 5))),
      reply: typeof afk['reply'] === 'string' ? afk['reply'].trim().slice(0, 120) : ''
    },
    remotes: remotesDraft(remotes),
    talk: { lookAtPlayers: isRecord(value['talk']) && value['talk']['lookAtPlayers'] === true },
    statline: { control: isRecord(value['statline']) && value['statline']['control'] === true },
    // Read as the file reads it: a missing figure is the shipped one, never 0.
    asks: normalizeAsks(value['asks']),
    aliases: asStatedPairs(value['aliases']),
    keys: asStatedPairs(value['keys']),
    rewrites: normalizeRewrites(value['rewrites'])
  };
}

/** The art block as the form holds it: the address unchecked, so a half-typed one stays in its field. */
function artDraft(value: unknown): ArtConfig {
  const block = isRecord(value) ? value : {};
  return {
    enabled: typeof block['enabled'] === 'boolean' ? block['enabled'] : DEFAULT_ART.enabled,
    rooms: typeof block['rooms'] === 'boolean' ? block['rooms'] : DEFAULT_ART.rooms,
    server: text(block['server']).slice(0, 400)
  };
}

function peersDraft(value: unknown): PeersConfig {
  const block = isRecord(value) ? value : {};
  return {
    enabled: typeof block['enabled'] === 'boolean' ? block['enabled'] : DEFAULT_PEERS.enabled,
    server: text(block['server']).slice(0, 400)
  };
}

/**
 * The options file's own draft, from a window.
 *
 * Parsed rather than checked, like every other payload here: this one becomes
 * `global/default.yaml`, which every character inherits, so a malformed field
 * is not one character dialling somewhere nobody chose but all of them.
 *
 * Nothing is refused for being out of range. Every number is clamped and every
 * union falls back, because there is no field on this form whose being odd is
 * worth losing the rest of the form over — the one thing that *is* refused is
 * a payload that is not a record at all, which is a bug rather than a value.
 */
export function asGlobalDraft(value: unknown): GlobalDraft | null {
  if (!isRecord(value)) return null;

  const connection = isRecord(value['connection']) ? value['connection'] : {};
  const login = isRecord(connection['login']) ? connection['login'] : {};
  const terminal = isRecord(value['terminal']) ? value['terminal'] : {};
  const ui = isRecord(value['ui']) ? value['ui'] : {};
  const vitals = isRecord(ui['vitals']) ? ui['vitals'] : {};
  const alerts = isRecord(ui['alerts']) ? ui['alerts'] : {};
  const consoleUi = isRecord(ui['console']) ? ui['console'] : {};
  const logging = isRecord(value['logging']) ? value['logging'] : {};
  const automation = isRecord(value['automation']) ? value['automation'] : {};
  const idle = isRecord(automation['idle']) ? automation['idle'] : {};
  const pacing = isRecord(automation['pacing']) ? automation['pacing'] : {};
  const walk = isRecord(automation['walk']) ? automation['walk'] : {};
  const spells = isRecord(automation['spells']) ? automation['spells'] : {};
  const remotes = isRecord(automation['remotes']) ? automation['remotes'] : {};

  /*
   * The character blocks, read by the function that already knows how. It
   * needs a server to return anything at all -- rule 2 of `profiles.ts` -- and
   * the options file names no server of its own, so one is supplied and
   * thrown away. Better than a second copy of eight blocks' worth of clamping
   * that could drift from the first.
   */
  const asIf = asProfileDraft({
    ...automation,
    server: { kind: 'inline', host: 'x', port: 1, encoding: 'cp437' },
    alerts
  });
  if (asIf === null) return null;

  return {
    connection: {
      host: text(connection['host']).slice(0, 255),
      port: port(connection['port']) ?? 23,
      encoding: encoding(connection['encoding']) ?? 'cp437',
      login: { steps: asLoginSteps(login['steps']) }
    },
    terminal: {
      fontFamily: text(terminal['fontFamily']).slice(0, 200),
      fontSize: clamp(terminal['fontSize'], 8, 48, 16),
      // A scrollback of nothing is a console you cannot read back, and one of
      // millions is memory nobody asked for.
      scrollback: clamp(terminal['scrollback'], 100, 1_000_000, 100_000),
      cursorBlink: terminal['cursorBlink'] === true,
      cursorStyle: oneOf(terminal['cursorStyle'], ['block', 'underline', 'bar'] as const, 'block'),
      timestamps: terminal['timestamps'] === true,
      roomNumbers: terminal['roomNumbers'] !== false,
      gearSwaps: terminal['gearSwaps'] !== false,
      localEcho: terminal['localEcho'] === true,
      lineOnEnter: terminal['lineOnEnter'] === true
    },
    ui: {
      fontFamily: text(ui['fontFamily']).slice(0, 200),
      theme: isThemePreference(ui['theme']) ? ui['theme'] : DEFAULT_CONFIG.ui.theme,
      density: oneOf(ui['density'], DENSITY_PREFERENCES, 'auto'),
      tabs: oneOf(ui['tabs'], ['top', 'left', 'right'] as const, 'left'),
      tabsAutoHide: ui['tabsAutoHide'] === true,
      cards: oneOf(ui['cards'], CARDS_SIDES, DEFAULT_CONFIG.ui.cards),
      routeView: oneOf(ui['routeView'], ROUTE_VIEWS, DEFAULT_CONFIG.ui.routeView),
      style: oneOf(ui['style'], UI_STYLES, DEFAULT_CONFIG.ui.style),
      activityBar: ui['activityBar'] !== false,
      showHud: ui['showHud'] !== false,
      showLogo: ui['showLogo'] !== false,
      partyRecap: ui['partyRecap'] !== false,
      consolePalette: isConsolePalette(consoleUi['palette'])
        ? consoleUi['palette']
        : DEFAULT_CONSOLE_PALETTE,
      consoleKeepDark: consoleUi['keepDark'] !== false,
      // Coerced to a dark theme rather than refused: naming a light one is a
      // contradiction, not a preference. See `normalizeConsoleUi`.
      consoleDarkTheme: isDarkTheme(consoleUi['darkTheme'])
        ? consoleUi['darkTheme']
        : DEFAULT_THEME,
      vitals: { hp: asVital(vitals['hp']), mana: asVital(vitals['mana']) },
      alerts: asIf.alerts,
      rewrites: normalizeRewrites(ui['rewrites'])
    },
    logging: {
      enabled: logging['enabled'] === true,
      directory: text(logging['directory']).slice(0, 400),
      capture: logging['capture'] === true,
      keepDays: clamp(logging['keepDays'], 0, LOG_DAYS_MAX, DEFAULT_LOGGING.keepDays),
      fights: logging['fights'] === true,
      conversations: logging['conversations'] === true,
      conversationDays: clamp(
        logging['conversationDays'],
        1,
        LOG_DAYS_MAX,
        DEFAULT_LOGGING.conversationDays
      ),
      playerDays: clamp(logging['playerDays'], 0, LOG_DAYS_MAX, DEFAULT_LOGGING.playerDays),
      maxBytes: clamp(logging['maxBytes'], 0, 1_000_000_000, 50_000_000)
    },
    gameView: normalizeGameView(value['gameView']),
    art: artDraft(value['art']),
    peers: peersDraft(value['peers']),
    // A select and a switch: nothing is half-typed, so the draft is the config's own reading.
    updates: normalizeUpdates(value['updates']),
    api: apiSwitches(value['api']),
    rooms: statedRoomNames(value['rooms']),
    filters: statedFilters(value['filters']),
    automation: {
      enabled: automation['enabled'] === true,
      onEnterRealm: words(automation['onEnterRealm'], 16),
      onPartyChange: word(automation['onPartyChange']),
      idle: {
        enabled: idle['enabled'] === true,
        // Never under five seconds: the server acknowledges one command per
        // status line, and anything faster starves the queue.
        afterSeconds: clamp(idle['afterSeconds'], 5, 3600, 45),
        command: word(idle['command'])
      },
      pacing: {
        window: clamp(pacing['window'], 1, 50, 8),
        minGapMs: clamp(pacing['minGapMs'], 0, 10_000, 120),
        ackTimeoutMs: clamp(pacing['ackTimeoutMs'], 100, 60_000, 4000)
      },
      walk: {
        stepTimeoutMs: clamp(walk['stepTimeoutMs'], 200, 60_000, 4000),
        clearAfterSeconds: clamp(walk['clearAfterSeconds'], 0, 3600, 20),
        ...loopChoices(walk)
      },
      hangUp: { ...asIf.hangUp, penalties: asIf.hangUp.penalties === true },
      retreat: asIf.retreat,
      fleeGoto: asIf.fleeGoto,
      leaveHarm: asIf.leaveHarm,
      pvp: asIf.pvp,
      combat: asIf.combat,
      party: asIf.party,
      health: asIf.health,
      movement: asIf.movement,
      hunting: asIf.hunting,
      train: asIf.train,
      quests: asIf.quests,
      gear: asIf.gear,
      afk: asIf.afk,
      spells: {
        autoChoose: spells['autoChoose'] === true,
        attack: text(spells['attack']).slice(0, 40),
        areaAttack: text(spells['areaAttack']).slice(0, 40),
        areaMinMobs: Math.max(1, Math.min(99, Math.round(Number(spells['areaMinMobs']) || 3))),
        areaMinMana: unit(spells['areaMinMana']),
        areaPrecast: text(spells['areaPrecast']).slice(0, 40),
        attackFallback: text(spells['attackFallback']).slice(0, 40),
        attackCasts: casts(spells['attackCasts']),
        attackMinMana: unit(spells['attackMinMana']),
        fallbackCasts: casts(spells['fallbackCasts']),
        fallbackMinMana: unit(spells['fallbackMinMana']),
        attackThird: text(spells['attackThird']).slice(0, 40),
        thirdCasts: casts(spells['thirdCasts']),
        thirdMinMana: unit(spells['thirdMinMana']),
        areaCasts: casts(spells['areaCasts']),
        drain: text(spells['drain']).slice(0, 40),
        areaDrain: text(spells['areaDrain']).slice(0, 40),
        drainBelow: unit(spells['drainBelow']),
        drainTo: unit(spells['drainTo']),
        heal: text(spells['heal']).slice(0, 40),
        healPartyWith: text(spells['healPartyWith']).slice(0, 40),
        healBelow: unit(spells['healBelow']),
        healBelowInCombat: unit(spells['healBelowInCombat']),
        healTo: unit(spells['healTo']),
        healParty: spells['healParty'] === true,
        autoChooseHeal: spells['autoChooseHeal'] === true,
        minMana: unit(spells['minMana']),
        healMinMana: unit(spells['healMinMana']),
        healMinManaInCombat: unit(spells['healMinManaInCombat']),
        cures: asCures(spells['cures']),
        blessings: asBlessings(spells['blessings']),
        notifyPartyOnWearOff: spells['notifyPartyOnWearOff'] === true,
        autoBless: spells['autoBless'] !== false,
        autoChooseBlessings: spells['autoChooseBlessings'] === true,
        armourSpells: spells['armourSpells'] !== false,
        invokeItems: spells['invokeItems'] === true,
        invokeWith: words(spells['invokeWith'], 32),
        ...spellWeights(spells),
        ...castOrderSettings(spells)
      },
      // Read by the function that already knows how, like the blocks above.
      loot: asIf.loot,
      drop: asIf.drop,
      outgrown: asIf.outgrown,
      search: asIf.search,
      banking: asIf.banking,
      supplies: asIf.supplies,
      remotes: remotesDraft(remotes),
      talk: {
        lookAtPlayers: isRecord(automation['talk']) && automation['talk']['lookAtPlayers'] === true
      },
      statline: {
        control: isRecord(automation['statline']) && automation['statline']['control'] === true
      },
      asks: normalizeAsks(automation['asks']),
      aliases: asStatedPairs(automation['aliases'])
    },
    loops: asLoops(value['loops'], LOOP_LIMITS),
    keys: asStatedPairs(value['keys']),
    extensions: normalizeExtensionSwitches(value['extensions'])
  };
}

function asVital(value: unknown): VitalDraft {
  const record = isRecord(value) ? value : {};
  return { caution: unit(record['caution']), critical: unit(record['critical']) };
}

/** A whole number inside a range, defaulted rather than refused. */
function clamp(value: unknown, low: number, high: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, Math.trunc(number)));
}

/** One command word. A field somebody typed a sentence into is not one. */
/**
 * A 0-1 fraction from a payload that crossed the wire.
 *
 * Every threshold this client holds is a fraction of maximum rather than a
 * number of points, so one setting holds at every level — and every one of them
 * is clamped twice: here, because this is the boundary and a payload that
 * reached the network is parsed rather than trusted, and again in
 * `normalizeConfig`, because a file somebody edited by hand never came through
 * here at all.
 */
function unit(value: unknown, fallback = 0): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(1, Math.max(0, number));
}

/** A cast limit per target: 0 to 99, where 0 is no limit, so an unreadable figure is 0. */
function casts(value: unknown): number {
  return Math.max(0, Math.min(99, Math.round(Number(value) || 0)));
}

function word(value: unknown): string {
  return firstWord(text(value));
}

/**
 * A list of names or verbs from the form.
 *
 * Kept as whole entries rather than split on whitespace, because a monster is
 * called `giant rat` and splitting would make it two. The command lists are
 * clamped to a single word by `normalizeCombat`, which is where the difference
 * belongs — this is the boundary parser and its job is to refuse nonsense, not
 * to decide what a round verb is.
 */
/**
 * The remotes a form states, keeping only ones the union has.
 *
 * The runtime half of the closed union, in the draft layer as well as the
 * config layer — a form is a place a value arrives from outside just as much as
 * a YAML file is, and a name that got past here would be written to the user's
 * own options file and dropped on the way back in, which reads as a permission
 * that will not stick.
 */
function remoteNames(value: unknown): RemoteName[] {
  if (!Array.isArray(value)) return [];
  const names = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().toLowerCase().replace(/^@/, ''))
    .filter(isRemoteName);
  return [...new Set(names)];
}

/** The per-player grants, keyed lower-case and bounded like every other list here. */
function playerGrants(value: unknown): Record<string, RemoteGrant> {
  if (!isRecord(value)) return {};
  const out: Record<string, RemoteGrant> = {};
  for (const [name, grant] of Object.entries(value).slice(0, MOST_PLAYER_GRANTS)) {
    const key = text(name).toLowerCase().slice(0, 64);
    if (key.length === 0 || !isRecord(grant)) continue;
    out[key] = {
      allow: remoteNames(grant['allow']),
      deny: remoteNames(grant['deny']),
      allowAll: grant['allowAll'] === true,
      autoInvite: grant['autoInvite'] === true,
      ...(asPeerGrant(grant) ?? NO_PEER_GRANT)
    };
  }
  return out;
}

function words(value: unknown, limit = 8): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const one = text(entry).slice(0, 64);
    if (one.length > 0) out.push(one);
    if (out.length >= limit) break;
  }
  return out;
}

function engagePolicy(value: unknown): EngagePolicy {
  return ENGAGE_POLICIES.includes(value as EngagePolicy) ? (value as EngagePolicy) : 'hostile';
}

/** The cure names, trimmed and bounded like every other spell name here. */
function asCures(value: unknown): CuresDraft {
  const raw = isRecord(value) ? value : {};
  return {
    blindness: text(raw['blindness']).slice(0, 40),
    poison: text(raw['poison']).slice(0, 40),
    disease: text(raw['disease']).slice(0, 40),
    freedom: text(raw['freedom']).slice(0, 40)
  };
}

/**
 * The blessing list, parsed rather than trusted. A row with no spell is
 * dropped — the spell is both what is sent and the row's identity, and has
 * no value that means anything absent — and two rows naming one spell *and
 * one target* are one, the first winning, since the order is the priority
 * (the same spell on self and on party is two legitimate rows). The party clock
 * is floored at thirty seconds so a typo cannot cast every tick; a self row
 * carries no clock at all, its watchdog being measured rather than typed.
 * `inCombat` defaults by target, the same reading `normalizeBlessings`
 * gives the options file.
 */
function asBlessings(value: unknown): BlessingDraft[] {
  if (!Array.isArray(value)) return [];
  const rows: BlessingDraft[] = [];
  for (const row of value.filter(isRecord).slice(0, 16)) {
    const spell = text(row['spell']).slice(0, 40);
    if (spell.length === 0) continue;
    const target: BlessingTarget = row['target'] === 'party' ? 'party' : 'self';
    const until = target === 'self' ? asCastUntil(row['until']) : undefined;
    const belowHealth = target === 'self' ? unit(row['belowHealth']) : 0;
    if (
      rows.some(
        (seen) => seen.spell.toLowerCase() === spell.toLowerCase() && seen.target === target
      )
    )
      continue;
    rows.push({
      spell,
      target,
      minMana: unit(row['minMana']),
      inCombat: typeof row['inCombat'] === 'boolean' ? row['inCombat'] : target === 'self',
      whileResting: row['whileResting'] === true,
      ...(target === 'party'
        ? {
            fallbackSeconds: Math.min(
              86_400,
              Math.max(30, Math.trunc(Number(row['fallbackSeconds']) || 300))
            )
          }
        : {}),
      ...(until !== undefined ? { until } : {}),
      ...(belowHealth > 0 ? { belowHealth } : {})
    });
  }
  return rows;
}
