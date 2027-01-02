/**
 * What a controller and a sharer running different builds agree on. Two
 * players' installs are rarely the same build, and remote control carries the
 * sharer's own answers and pushes, so the controller reads them here before
 * any window does. See `mudengine-session` › *Peers*.
 *
 * A field an older sharer does not send takes this build's empty value, the
 * one a fresh session starts with, and is named so the controller can record
 * it. A channel an older sharer does not have is refused by it
 * (`RelayDesk.placed`), which a window already reads as a refused call.
 * Neither raises the contract.
 */
import { NO_WEEKLIES } from './weeklies';
import { EMPTY_AUTOMATION } from './automation';
import { EMPTY_CHARACTER } from './character';
import { Invoke, Push } from './ipc';
import { NO_LOOP } from './loops';
import { NO_LOOPS_THROUGH } from './movement';
import { NO_PARTY_HOLD } from './partyHold';
import { byWire } from './peerRelay';
import type { PeerSheet } from './peers';
import { NO_PILLS } from './pills';
import { NO_TALLY } from './tally';
import { isRecord } from './values';
import { IDLE_WALK } from './walk';

/**
 * The remote-control contract this build runs. Raised when a relayed
 * channel's arguments or answer change shape, or a field changes meaning or
 * goes away; a controller opens only a sharer on the same one. Left alone on
 * 2026-12-24 when the estimate's first stretch became the whole of it
 * (`ArrivalEstimate.underWay`): an older controller draws that one stretch
 * too long, which costs less than refusing it remote control. And on
 * 2026-12-30 when starting a loop took `run`: an older sharer walks to the
 * loop instead, fighting on the way. And on 2026-12-31 when finding a monster
 * took `lookFirst`: an older sharer stops in the monster's room.
 */
export const RELAY_CONTRACT = 1;

/** The contract of a sharer whose build predates `PeerSheet.relay`: the first one. */
const FIRST_RELAY_CONTRACT = 1;

/** The contract a sharer's sheet says its build runs. */
export function relayContractOf(sheet: PeerSheet): number {
  return sheet.relay ?? FIRST_RELAY_CONTRACT;
}

/** A value as relayed, and the fields of it this build filled in, by path. */
export interface Relayed {
  readonly value: unknown;
  readonly filled: readonly string[];
}

/** How a channel's value is read: what the sharer's build lacks filled in, or taken as sent. */
type Fill = (sent: unknown, filled: string[]) => unknown;

/** `sent` with each field of `empty` it lacks taken from `empty`, records merged key by key. */
function fillFrom(empty: unknown, sent: unknown, at: string, filled: string[]): unknown {
  if (!isRecord(empty) || !isRecord(sent)) return sent;
  const out: Record<string, unknown> = { ...sent };
  for (const [key, value] of Object.entries(empty)) {
    const path = at === '' ? key : `${at}.${key}`;
    if (sent[key] === undefined) {
      out[key] = value;
      filled.push(path);
    } else out[key] = fillFrom(value, sent[key], path, filled);
  }
  return out;
}

const asSent: Fill = (sent) => sent;
const filledAs =
  (empty: object, at = ''): Fill =>
  (sent, filled) =>
    fillFrom(empty, sent, at, filled);

const character = filledAs(EMPTY_CHARACTER);
const tally = filledAs(NO_TALLY);
const walk = filledAs(IDLE_WALK);
const loop = filledAs(NO_LOOP);
const automation = filledAs(EMPTY_AUTOMATION);

/** The snapshot's own fields a fresh session starts with, where a sharer's build may predate them. */
const SNAPSHOT_EMPTY = {
  bossDue: null,
  bosses: [],
  partyHold: NO_PARTY_HOLD,
  pills: NO_PILLS,
  weeklies: NO_WEEKLIES
};

const snapshot: Fill = (sent, filled) =>
  isRecord(sent)
    ? {
        ...(fillFrom(SNAPSHOT_EMPTY, sent, '', filled) as Record<string, unknown>),
        character: filledAs(EMPTY_CHARACTER, 'character')(sent['character'], filled),
        statsBase: filledAs(NO_TALLY, 'statsBase')(sent['statsBase'], filled),
        walk: filledAs(IDLE_WALK, 'walk')(sent['walk'], filled),
        loop: filledAs(NO_LOOP, 'loop')(sent['loop'], filled),
        automation: filledAs(EMPTY_AUTOMATION, 'automation')(sent['automation'], filled)
      }
    : sent;

/** How each call's answer is read. Over every channel, so a new one does not compile without a choice. */
const ANSWER_FILLS: { readonly [K in keyof typeof Invoke]: Fill } = {
  connect: asSent,
  disconnect: asSent,
  getState: asSent,
  getTelnetLog: asSent,
  getLines: asSent,
  getDebug: asSent,
  getUnread: asSent,
  saveDebug: asSent,
  getCharacter: character,
  routeTo: asSent,
  routeWays: asSent,
  routeBetween: asSent,
  routeBoxes: asSent,
  walkPages: asSent,
  walkPage: asSent,
  walkedRooms: asSent,
  walkRoute: asSent,
  collectThenWalk: asSent,
  acquireItem: asSent,
  previewAreaSearch: asSent,
  searchArea: asSent,
  previewMobFind: asSent,
  findMob: asSent,
  listGangShops: asSent,
  sortGanghouse: asSent,
  houseReport: asSent,
  cashRunTokens: asSent,
  startCashRun: asSent,
  startMoving: asSent,
  stopMoving: asSent,
  inheritedMobRules: asSent,
  monsterRule: asSent,
  setMonsterRule: asSent,
  treatMonster: asSent,
  portrait: asSent,
  shares: asSent,
  controlOpen: asSent,
  controlClose: asSent,
  controlStop: asSent,
  savePortrait: asSent,
  roomArt: asSent,
  saveCardLayout: asSent,
  chooseCardLayoutFile: asSent,
  readCardLayout: asSent,
  walkOnWithoutParty: asSent,
  removeFromParty: asSent,
  undoPartyRemoval: asSent,
  removeLeftBehind: asSent,
  undoLeftBehind: asSent,
  answerPartyShort: asSent,
  stepBack: asSent,
  listLoops: asSent,
  startLoop: asSent,
  recentLoops: asSent,
  runLoop: asSent,
  loopJoin: asSent,
  loopLap: asSent,
  loopThrough: filledAs(NO_LOOPS_THROUGH),
  reverseLoop: asSent,
  loopCatalogue: asSent,
  draftLoop: asSent,
  importMegamud: asSent,
  editableLoops: asSent,
  openLoop: asSent,
  getWalk: asSent,
  getAutomation: asSent,
  listExtensions: asSent,
  extensionAction: asSent,
  setTask: asSent,
  listSessions: asSent,
  listProfiles: asSent,
  loadProfile: asSent,
  unloadProfile: asSent,
  attach: snapshot,
  detach: asSent,
  backscrollPage: asSent,
  talkPage: asSent,
  reorderSessions: asSent,
  popOut: asSent,
  popIn: asSent,
  raiseWindowOf: asSent,
  gatherWindows: asSent,
  raiseWindow: asSent,
  getConfig: asSent,
  getInternal: asSent,
  getUpdate: asSent,
  getApi: asSent,
  setApiPassword: asSent,
  checkForUpdate: asSent,
  chooseUpdate: asSent,
  restartForUpdate: asSent,
  revealConfig: asSent,
  revealProfiles: asSent,
  revealServers: asSent,
  revealLogs: asSent,
  browseHome: asSent,
  copyText: asSent,
  pasteText: asSent,
  copyImage: asSent,
  saveProfile: asSent,
  createProfile: asSent,
  sharedSettings: asSent,
  saveSharedSettings: asSent,
  deleteProfile: asSent,
  saveServer: asSent,
  saveGlobal: asSent,
  setRemoteGrant: asSent,
  setGangRemotes: asSent,
  setRemoteGangpath: asSent,
  setAutomationSwitch: asSent,
  setThreshold: asSent,
  saneDefaults: asSent,
  adoptSaneDefaults: asSent,
  chooseMegamudFile: asSent,
  megamudSettings: asSent,
  adoptMegamudSettings: asSent,
  setSupplies: asSent,
  setStash: asSent,
  setAutoDrop: asSent,
  setAutoSell: asSent,
  goThroughPortals: asSent,
  avoidVortexes: asSent,
  deleteServer: asSent,
  addLoop: asSent,
  settingsSnapshot: asSent,
  chooseRealm: asSent,
  exportCharacter: asSent,
  chooseCharacterFile: asSent,
  importCharacter: asSent,
  forgetServerKey: asSent,
  huntRealm: asSent,
  huntEvaluate: asSent,
  huntSwaps: asSent,
  huntSearch: asSent,
  huntScore: asSent,
  huntSearchAll: asSent,
  huntSave: asSent,
  trainers: asSent,
  banks: asSent,
  supplyCounters: asSent,
  nearestPlaces: asSent,
  itemsServing: asSent,
  wards: asSent,
  invokeChoices: asSent,
  gearSetChoices: filledAs({ unplaced: [] }),
  blessingChoice: asSent,
  searchRooms: asSent,
  mobNames: asSent,
  worldInfo: asSent,
  realmWorld: asSent,
  questBook: asSent,
  questErrand: asSent,
  questPlan: asSent,
  questReach: asSent,
  questRun: asSent,
  questStop: asSent,
  weeklyPlan: asSent,
  weeklyRun: asSent,
  gearChoices: asSent,
  gearBlessItems: asSent,
  gearScrolls: asSent,
  gearPlan: asSent,
  gearTrip: asSent,
  gearStop: asSent,
  sellChoices: asSent,
  sellPlan: asSent,
  sellRun: asSent,
  sellStop: asSent,
  localMap: asSent,
  gameMap: asSent,
  roomBrief: asSent,
  slotGear: filledAs({ swings: null }),
  chosenWords: asSent,
  wearer: asSent,
  lookup: asSent,
  forget: asSent,
  forgetFind: asSent,
  forgetCharacter: asSent,
  answerLowLives: asSent,
  resetStats: asSent,
  names: asSent,
  ask: asSent,
  locate: asSent,
  gear: asSent,
  terminalAct: asSent,
  askRemote: asSent
};

/** How each push is read. Over every channel, so a new one does not compile without a choice. */
const PUSH_FILLS: { readonly [K in keyof typeof Push]: Fill } = {
  data: asSent,
  marks: asSent,
  state: asSent,
  telnet: asSent,
  notice: asSent,
  config: asSent,
  internal: asSent,
  update: asSent,
  api: asSent,
  line: asSent,
  debug: asSent,
  block: asSent,
  character: character,
  players: asSent,
  portrait: asSent,
  shares: asSent,
  roomArt: asSent,
  walk: walk,
  loop: loop,
  automation: automation,
  verdict: asSent,
  asks: asSent,
  statsBase: tally,
  sessions: asSent,
  profiles: asSent,
  learned: asSent,
  finds: asSent,
  shops: asSent,
  characterReset: asSent,
  lowLives: asSent,
  questSaid: asSent,
  questRun: asSent,
  weeklies: asSent,
  gearTrip: asSent,
  sellRun: asSent,
  partyHold: filledAs(NO_PARTY_HOLD),
  pills: asSent,
  bossDue: asSent,
  bosses: asSent,
  huntSearch: asSent
};

const ANSWERS = byWire<Fill>(Invoke, ANSWER_FILLS);
const PUSHES = byWire<Fill>(Push, PUSH_FILLS);

function read(fill: Fill | undefined, sent: unknown): Relayed {
  const filled: string[] = [];
  return { value: (fill ?? asSent)(sent, filled), filled };
}

/** A sharer's answer on `channel`, with what its build lacks filled in. */
export const relayedAnswer = (channel: string, sent: unknown): Relayed =>
  read(ANSWERS.get(channel), sent);

/** A sharer's push on `channel`, with what its build lacks filled in. */
export const relayedPush = (channel: string, sent: unknown): Relayed =>
  read(PUSHES.get(channel), sent);
