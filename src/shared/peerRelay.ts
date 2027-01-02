/**
 * Remote control as a whole window (todo 20261031-1156-01, the user's
 * 2026-11-11 reversal of the narrow contract): a character another player
 * gives control is a session in the controller's client, every card and the
 * console its own, its calls answered by the sharer's client over the
 * gateway. This file is what both ends agree on: which calls cross and which
 * stay, which pushes cross, and how a message is cut into frames.
 *
 * Each channel has a rule, and the tables are records over every channel, so
 * a channel added without one does not compile. A call crosses only when its
 * session argument is the shared character; the sharer checks the rule again
 * and never takes the controller's word for it. Nothing that hangs up, dials
 * anywhere but the character's own realm, reads or writes the account, deletes, changes who may control or share, or
 * touches the sharer's files other than the character's own settings (never its account, realm or login) crosses. See `mudengine-session` › *Peers*.
 */
import { Invoke, Push, Send } from './ipc';
import { MOST_PART_NUMBER, RELAY_PART_CHARS, type RelayPart } from './peerWire';
import { cutForParts } from './rpcParts';

/**
 * What a call naming a session does when that session is a character shared
 * with this client. `at` is the argument that names it.
 */
export type RelayRule =
  /**
   * Sent to the sharer's client and answered by it; with `requires`, only
   * where that argument is that value, and with `most`, only where no
   * argument past the first `most` is given; refused otherwise.
   */
  | {
      readonly kind: 'forward';
      readonly at: number;
      readonly requires?: { readonly at: number; readonly value: string };
      readonly most?: number;
    }
  /** Refused here and by the sharer, said as refused. */
  | { readonly kind: 'refused'; readonly at: number }
  /** Ends the control: closing the shared character's tab. */
  | { readonly kind: 'close'; readonly at: number }
  /** Names no session: always this client's own. */
  | { readonly kind: 'local' };

const forward: RelayRule = { kind: 'forward', at: 0 };
const refused: RelayRule = { kind: 'refused', at: 0 };
const local: RelayRule = { kind: 'local' };

export const RELAY_INVOKE: { readonly [K in keyof typeof Invoke]: RelayRule } = {
  /*
   * Dialling crosses so a controller can log a hung-up character back in
   * (Ray, 2026-12-09), only to the realm in the character's own file: a target
   * would send the sharer's account somewhere the sharer never chose. Hanging
   * up stays the sharer's, since a hangup costs on this realm family.
   */
  connect: { kind: 'forward', at: 0, most: 1 },
  disconnect: refused,
  getState: forward,
  getTelnetLog: forward,
  getLines: forward,
  // The raw trace carries what was typed at the login.
  getDebug: refused,
  getUnread: forward,
  saveDebug: refused,
  getCharacter: forward,
  routeTo: forward,
  routeWays: forward,
  routeBetween: forward,
  routeBoxes: forward,
  walkPages: forward,
  walkPage: forward,
  walkedRooms: forward,
  walkRoute: forward,
  collectThenWalk: forward,
  acquireItem: forward,
  previewAreaSearch: forward,
  searchArea: forward,
  previewMobFind: forward,
  findMob: forward,
  listGangShops: forward,
  sortGanghouse: forward,
  houseReport: forward,
  cashRunTokens: forward,
  startCashRun: forward,
  startMoving: forward,
  stopMoving: forward,
  inheritedMobRules: local,
  // The lists are the sharer's own files: a shared character's are neither read nor written here.
  monsterRule: local,
  setMonsterRule: refused,
  // A realm's monster rules are every character's of the sharer there.
  treatMonster: refused,
  portrait: forward,
  shares: refused,
  controlOpen: refused,
  controlClose: refused,
  controlStop: refused,
  savePortrait: refused,
  roomArt: forward,
  saveCardLayout: local,
  chooseCardLayoutFile: local,
  readCardLayout: local,
  walkOnWithoutParty: forward,
  removeFromParty: forward,
  undoPartyRemoval: forward,
  removeLeftBehind: forward,
  undoLeftBehind: forward,
  answerPartyShort: forward,
  stepBack: forward,
  listLoops: forward,
  startLoop: forward,
  recentLoops: forward,
  runLoop: forward,
  loopJoin: forward,
  loopLap: forward,
  loopThrough: forward,
  reverseLoop: forward,
  loopCatalogue: local,
  draftLoop: forward,
  importMegamud: forward,
  editableLoops: forward,
  openLoop: forward,
  getWalk: forward,
  getAutomation: forward,
  listExtensions: local,
  extensionAction: forward,
  setTask: forward,
  listSessions: local,
  listProfiles: local,
  loadProfile: refused,
  unloadProfile: { kind: 'close', at: 0 },
  attach: forward,
  detach: forward,
  backscrollPage: forward,
  talkPage: forward,
  reorderSessions: local,
  popOut: refused,
  popIn: refused,
  raiseWindowOf: refused,
  gatherWindows: local,
  raiseWindow: local,
  getConfig: local,
  getInternal: local,
  getUpdate: local,
  getApi: local,
  setApiPassword: local,
  checkForUpdate: local,
  chooseUpdate: local,
  restartForUpdate: local,
  revealConfig: local,
  revealProfiles: local,
  revealServers: local,
  revealLogs: local,
  browseHome: local,
  copyText: local,
  pasteText: local,
  copyImage: local,
  // The whole file, the account and its password among it (see sharedSettings below for the controller's part).
  saveProfile: refused,
  createProfile: refused,
  // Not saveProfile, which writes the whole file: these two leave out the account, realm, login and connect switches on the sharer's side.
  sharedSettings: forward,
  saveSharedSettings: forward,
  deleteProfile: refused,
  saveServer: local,
  saveGlobal: local,
  // Who may send this character remotes is its player's alone.
  setRemoteGrant: refused,
  setGangRemotes: refused,
  setRemoteGangpath: refused,
  setAutomationSwitch: forward,
  setThreshold: forward,
  saneDefaults: forward,
  adoptSaneDefaults: forward,
  // The file is on this client's disk, so a shared character has no settings file here to change.
  chooseMegamudFile: local,
  megamudSettings: local,
  adoptMegamudSettings: local,
  setSupplies: forward,
  setStash: forward,
  setAutoDrop: forward,
  setAutoSell: forward,
  goThroughPortals: forward,
  avoidVortexes: forward,
  deleteServer: local,
  // A loop saved for the shared character goes into its own file, never the sharer's shared folders.
  addLoop: { kind: 'forward', at: 1, requires: { at: 0, value: 'profile' } },
  settingsSnapshot: local,
  chooseRealm: local,
  exportCharacter: refused,
  chooseCharacterFile: local,
  importCharacter: local,
  forgetServerKey: local,
  huntRealm: forward,
  huntEvaluate: forward,
  huntSwaps: forward,
  huntSearch: forward,
  huntScore: forward,
  huntSearchAll: forward,
  // The saved characters are every character's of the sharer on that realm.
  huntSave: refused,
  trainers: forward,
  banks: forward,
  supplyCounters: forward,
  nearestPlaces: forward,
  itemsServing: forward,
  wards: forward,
  invokeChoices: forward,
  gearSetChoices: forward,
  blessingChoice: forward,
  searchRooms: forward,
  mobNames: forward,
  worldInfo: forward,
  realmWorld: local,
  questBook: forward,
  questErrand: forward,
  questPlan: forward,
  questReach: forward,
  questRun: forward,
  questStop: forward,
  weeklyPlan: forward,
  weeklyRun: forward,
  gearChoices: forward,
  gearBlessItems: forward,
  gearScrolls: forward,
  gearPlan: forward,
  gearTrip: forward,
  gearStop: forward,
  sellChoices: forward,
  sellPlan: forward,
  sellRun: forward,
  sellStop: forward,
  localMap: forward,
  gameMap: forward,
  roomBrief: forward,
  slotGear: forward,
  chosenWords: forward,
  wearer: forward,
  lookup: forward,
  // What the realm remembers is every character's of the sharer there, as its monster rules are.
  forget: refused,
  forgetFind: refused,
  // Forgetting a character's records, and logging in at its last lives, are its player's.
  forgetCharacter: refused,
  answerLowLives: refused,
  resetStats: forward,
  names: forward,
  ask: forward,
  locate: forward,
  gear: forward,
  terminalAct: forward,
  askRemote: forward
};

export const RELAY_SEND: { readonly [K in keyof typeof Send]: RelayRule } = {
  clientReady: local,
  input: forward,
  macro: forward,
  dropMacro: forward,
  // The sharer's terminal is the size its own window made it; the realm wraps to that.
  resize: refused,
  lostEnter: forward,
  // A card's settings are the controlling window's own, and so is its record.
  cardSettings: local,
  // Asked and answered in the controlling window; the call it lets go is forwarded.
  followerAnswer: local,
  diagnostics: local,
  debugFeed: local,
  // The controller's own client sends its windows the blocks each reads; the sharer relays them all.
  everyBlock: local,
  // The same of what only a character's own cards draw (`SHOWN_PUSHES`).
  showing: local
};

/**
 * The pushes about the shared character that cross to the controller.
 * Not the diagnostics feeds (each window asks for its own), nothing about
 * sharing, and no prompt only the sharer's player may answer.
 */
export const RELAY_PUSH: { readonly [K in keyof typeof Push]: boolean } = {
  data: true,
  marks: true,
  state: true,
  telnet: true,
  notice: true,
  config: false,
  internal: false,
  update: false,
  api: false,
  line: false,
  debug: false,
  block: true,
  character: true,
  players: true,
  portrait: true,
  shares: false,
  roomArt: true,
  walk: true,
  loop: true,
  automation: true,
  verdict: true,
  asks: true,
  statsBase: true,
  sessions: false,
  profiles: false,
  learned: true,
  finds: true,
  shops: true,
  characterReset: false,
  lowLives: false,
  questSaid: true,
  questRun: true,
  weeklies: true,
  gearTrip: true,
  sellRun: true,
  partyHold: true,
  pills: true,
  bossDue: true,
  bosses: true,
  huntSearch: true
};

/** A table over channel names, looked up by wire name. */
export const byWire = <T>(
  channels: Readonly<Record<string, string>>,
  table: Readonly<Record<string, T>>
): ReadonlyMap<string, T> =>
  new Map(Object.entries(channels).map(([name, wire]) => [wire, table[name] as T]));

const INVOKE_RULES = byWire<RelayRule>(Invoke, RELAY_INVOKE);
const SEND_RULES = byWire<RelayRule>(Send, RELAY_SEND);
const PUSH_CROSSES = byWire<boolean>(Push, RELAY_PUSH);

/** A call's rule by its wire name; a channel this build does not know is refused. */
export function relayRule(kind: 'invoke' | 'send', channel: string): RelayRule {
  return (kind === 'invoke' ? INVOKE_RULES : SEND_RULES).get(channel) ?? refused;
}

/** Whether `args` meet what a forwarding rule requires of its other arguments. */
export function relayAllows(rule: RelayRule, args: readonly unknown[]): boolean {
  if (rule.kind !== 'forward') return false;
  if (rule.most !== undefined && args.slice(rule.most).some((arg) => arg !== undefined)) {
    return false;
  }
  return rule.requires === undefined || args[rule.requires.at] === rule.requires.value;
}

/** Whether a push on `channel` about the shared character crosses. */
export const relayPushCrosses = (channel: string): boolean => PUSH_CROSSES.get(channel) === true;

/**
 * What a crossing call names its session by: the controller's client does not
 * know the sharer's session, and the sharer's does not know the controller's.
 * Each end puts its own in place of this.
 */
export const SHARED_SESSION = '@shared';

/**
 * The largest message sent or put back together. The sharer answers a call
 * whose answer is larger with a refusal (a console read far back, which the
 * controller can ask for in smaller pages), and the gateway's buffer holds
 * two of these.
 */
export const RELAY_MOST_MESSAGE_CHARS = 4_194_304;

/** The message number after `n`: both ends read it, as a frame number and a call's id, from 1. */
export const nextRelayNumber = (n: number): number => (n + 1 >= MOST_PART_NUMBER ? 1 : n + 1);

/** A whole message's text read by `parser`, or null where it is not JSON or not what it should be. */
export function readRelayMessage<T>(text: string, parser: (value: unknown) => T | null): T | null {
  try {
    return parser(JSON.parse(text));
  } catch {
    return null;
  }
}

/** `text` as the frames that carry it, numbered `n`. */
export function* relayParts(n: number, text: string): Generator<RelayPart> {
  const pieces = cutForParts(text, RELAY_PART_CHARS);
  for (const [index, piece] of pieces.entries()) {
    yield { n, text: piece, more: index < pieces.length - 1 };
  }
}

/** The parts of each message under way, put back together in order. */
export class RelayJoin {
  private readonly open = new Map<number, string[]>();
  private chars = 0;

  /** The whole message once its last part is in, null before; 'too-long' past the bound. */
  take(part: RelayPart): string | null | 'too-long' {
    const pieces = this.open.get(part.n) ?? [];
    pieces.push(part.text);
    this.chars += part.text.length;
    if (this.chars > RELAY_MOST_MESSAGE_CHARS) {
      this.clear();
      return 'too-long';
    }
    if (part.more) {
      this.open.set(part.n, pieces);
      return null;
    }
    this.open.delete(part.n);
    const text = pieces.join('');
    this.chars -= text.length;
    return text;
  }

  clear(): void {
    this.open.clear();
    this.chars = 0;
  }
}

const REMOTE_PREFIX = '@remote:';

/**
 * The session a character shared with `via` is in this client: never a
 * profile id, which holds no `@` or `:` (`readProfileId`), so nothing here
 * can take it for a file of its own.
 */
export const remoteSessionId = (via: string, name: string): string =>
  `${REMOTE_PREFIX}${via}:${name.toLowerCase()}`;

export const isRemoteSessionId = (id: string): boolean => id.startsWith(REMOTE_PREFIX);
