/**
 * The only bridge between the sandboxed renderer and the main process.
 *
 * Every method here mirrors an entry in the `IpcApi` contract, exposed as
 * `WireApi`: each push is handed over as its JSON text, and the window's
 * `lib/wire.ts` makes the `IpcApi` everything else reads. Subscription helpers
 * return an unsubscribe function so React effects can clean up without
 * leaking listeners across hot reloads.
 *
 * Anything belonging to a session takes its id as the first argument, and every
 * pushed payload arrives as `Addressed<T>`. That is the contract's doing, not a
 * convention observed here — a call that forgets which character it means does
 * not compile.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

import { Invoke, Push, Send, type PushText, type SessionId, type WireApi } from '../shared/ipc';
import type { ConnectionTarget, LostEnter, TerminalSize } from '../shared/types';

/**
 * A push, handed to the window as the JSON text main sent: a string crosses
 * the context bridge as one copy, an object property by property
 * (`PUSH_METHODS`). The window parses it (`lib/wire.ts`).
 */
function subscribe(channel: string, handler: (text: PushText) => void): () => void {
  const listener = (_event: IpcRendererEvent, text: PushText): void => handler(text);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: WireApi = {
  // The preload is only ever Electron's; the web bridge says `web` of itself.
  host: 'electron',

  clientReady: () => ipcRenderer.send(Send.clientReady),
  input: (session: SessionId, data: string) => ipcRenderer.send(Send.input, session, data),
  macro: (session: SessionId, line: string) => ipcRenderer.send(Send.macro, session, line),
  dropMacro: (session: SessionId) => ipcRenderer.send(Send.dropMacro, session),
  resize: (session: SessionId, size: TerminalSize) => ipcRenderer.send(Send.resize, session, size),
  lostEnter: (session: SessionId, report: LostEnter) =>
    ipcRenderer.send(Send.lostEnter, session, report),
  cardSettings: (session: SessionId, card: string, change: string) =>
    ipcRenderer.send(Send.cardSettings, session, card, change),
  followerAnswer: (session: SessionId, leader: string, goes: boolean) =>
    ipcRenderer.send(Send.followerAnswer, session, leader, goes),
  diagnostics: (on: boolean) => ipcRenderer.send(Send.diagnostics, on),
  debugFeed: (on: boolean) => ipcRenderer.send(Send.debugFeed, on),
  everyBlock: (session: SessionId, on: boolean) => ipcRenderer.send(Send.everyBlock, session, on),
  showing: (session: SessionId, on: boolean) => ipcRenderer.send(Send.showing, session, on),

  connect: (session, target?: ConnectionTarget) =>
    ipcRenderer.invoke(Invoke.connect, session, target),
  disconnect: (session) => ipcRenderer.invoke(Invoke.disconnect, session),
  getState: (session) => ipcRenderer.invoke(Invoke.getState, session),
  getTelnetLog: (session) => ipcRenderer.invoke(Invoke.getTelnetLog, session),
  getLines: (session) => ipcRenderer.invoke(Invoke.getLines, session),
  getDebug: (session) => ipcRenderer.invoke(Invoke.getDebug, session),
  getUnread: (session) => ipcRenderer.invoke(Invoke.getUnread, session),
  saveDebug: (session) => ipcRenderer.invoke(Invoke.saveDebug, session),
  getCharacter: (session) => ipcRenderer.invoke(Invoke.getCharacter, session),
  routeTo: (session, map, room) => ipcRenderer.invoke(Invoke.routeTo, session, map, room),
  routeWays: (session, map, room) => ipcRenderer.invoke(Invoke.routeWays, session, map, room),
  routeBetween: (session, from, to) => ipcRenderer.invoke(Invoke.routeBetween, session, from, to),
  routeBoxes: (session, route) => ipcRenderer.invoke(Invoke.routeBoxes, session, route),
  walkPages: (session) => ipcRenderer.invoke(Invoke.walkPages, session),
  walkPage: (session, paging, index) => ipcRenderer.invoke(Invoke.walkPage, session, paging, index),
  walkedRooms: (session, from) => ipcRenderer.invoke(Invoke.walkedRooms, session, from),
  walkRoute: (session, route, run) => ipcRenderer.invoke(Invoke.walkRoute, session, route, run),
  startMoving: (session, loop, confirmed) =>
    ipcRenderer.invoke(Invoke.startMoving, session, loop, confirmed),
  collectThenWalk: (session, items, route, run) =>
    ipcRenderer.invoke(Invoke.collectThenWalk, session, items, route, run),
  acquireItem: (session, item) => ipcRenderer.invoke(Invoke.acquireItem, session, item),
  previewAreaSearch: (session, radius) =>
    ipcRenderer.invoke(Invoke.previewAreaSearch, session, radius),
  searchArea: (session, radius, searches) =>
    ipcRenderer.invoke(Invoke.searchArea, session, radius, searches),
  previewMobFind: (session, name) => ipcRenderer.invoke(Invoke.previewMobFind, session, name),
  findMob: (session, name, lookFirst) =>
    ipcRenderer.invoke(Invoke.findMob, session, name, lookFirst),
  listGangShops: (session) => ipcRenderer.invoke(Invoke.listGangShops, session),
  sortGanghouse: (session) => ipcRenderer.invoke(Invoke.sortGanghouse, session),
  houseReport: (session) => ipcRenderer.invoke(Invoke.houseReport, session),
  cashRunTokens: (session) => ipcRenderer.invoke(Invoke.cashRunTokens, session),
  startCashRun: (session, ask) => ipcRenderer.invoke(Invoke.startCashRun, session, ask),
  stopMoving: (session) => ipcRenderer.invoke(Invoke.stopMoving, session),
  inheritedMobRules: (scope, realm) => ipcRenderer.invoke(Invoke.inheritedMobRules, scope, realm),
  monsterRule: (session, mob) => ipcRenderer.invoke(Invoke.monsterRule, session, mob),
  setMonsterRule: (session, scope, mob, row) =>
    ipcRenderer.invoke(Invoke.setMonsterRule, session, scope, mob, row),
  portrait: (session) => ipcRenderer.invoke(Invoke.portrait, session),
  shares: (session) => ipcRenderer.invoke(Invoke.shares, session),
  controlOpen: (session, name) => ipcRenderer.invoke(Invoke.controlOpen, session, name),
  controlClose: (session) => ipcRenderer.invoke(Invoke.controlClose, session),
  controlStop: (session) => ipcRenderer.invoke(Invoke.controlStop, session),
  savePortrait: (session) => ipcRenderer.invoke(Invoke.savePortrait, session),
  saveCardLayout: (name, text) => ipcRenderer.invoke(Invoke.saveCardLayout, name, text),
  chooseCardLayoutFile: () => ipcRenderer.invoke(Invoke.chooseCardLayoutFile),
  readCardLayout: (file) => ipcRenderer.invoke(Invoke.readCardLayout, file),
  roomArt: (session) => ipcRenderer.invoke(Invoke.roomArt, session),
  treatMonster: (session, mob, treat) =>
    ipcRenderer.invoke(Invoke.treatMonster, session, mob, treat),
  walkOnWithoutParty: (session) => ipcRenderer.invoke(Invoke.walkOnWithoutParty, session),
  removeFromParty: (session, who) => ipcRenderer.invoke(Invoke.removeFromParty, session, who),
  undoPartyRemoval: (session, who) => ipcRenderer.invoke(Invoke.undoPartyRemoval, session, who),
  removeLeftBehind: (session, key, item) =>
    ipcRenderer.invoke(Invoke.removeLeftBehind, session, key, item),
  undoLeftBehind: (session, key, item) =>
    ipcRenderer.invoke(Invoke.undoLeftBehind, session, key, item),
  answerPartyShort: (session, choice) =>
    ipcRenderer.invoke(Invoke.answerPartyShort, session, choice),
  stepBack: (session, confirmed) => ipcRenderer.invoke(Invoke.stepBack, session, confirmed),
  listLoops: (session) => ipcRenderer.invoke(Invoke.listLoops, session),
  startLoop: (session, name, run) => ipcRenderer.invoke(Invoke.startLoop, session, name, run),
  recentLoops: (session) => ipcRenderer.invoke(Invoke.recentLoops, session),
  reverseLoop: (session) => ipcRenderer.invoke(Invoke.reverseLoop, session),
  loopCatalogue: () => ipcRenderer.invoke(Invoke.loopCatalogue),
  saveGlobal: (draft) => ipcRenderer.invoke(Invoke.saveGlobal, draft),
  setRemoteGrant: (session, name, grant) =>
    ipcRenderer.invoke(Invoke.setRemoteGrant, session, name, grant),
  setGangRemotes: (session, remotes) => ipcRenderer.invoke(Invoke.setGangRemotes, session, remotes),
  setRemoteGangpath: (session, on) => ipcRenderer.invoke(Invoke.setRemoteGangpath, session, on),
  setAutomationSwitch: (session, name, on) =>
    ipcRenderer.invoke(Invoke.setAutomationSwitch, session, name, on),
  setThreshold: (session, which, value) =>
    ipcRenderer.invoke(Invoke.setThreshold, session, which, value),
  saneDefaults: (session) => ipcRenderer.invoke(Invoke.saneDefaults, session),
  adoptSaneDefaults: (session, paths) =>
    ipcRenderer.invoke(Invoke.adoptSaneDefaults, session, paths),
  chooseMegamudFile: () => ipcRenderer.invoke(Invoke.chooseMegamudFile),
  megamudSettings: (character, file) => ipcRenderer.invoke(Invoke.megamudSettings, character, file),
  adoptMegamudSettings: (character, file, paths) =>
    ipcRenderer.invoke(Invoke.adoptMegamudSettings, character, file, paths),
  setSupplies: (session, items) => ipcRenderer.invoke(Invoke.setSupplies, session, items),
  setStash: (session, stash) => ipcRenderer.invoke(Invoke.setStash, session, stash),
  setAutoDrop: (session, item, on) => ipcRenderer.invoke(Invoke.setAutoDrop, session, item, on),
  goThroughPortals: (session, portals) =>
    ipcRenderer.invoke(Invoke.goThroughPortals, session, portals),
  avoidVortexes: (session) => ipcRenderer.invoke(Invoke.avoidVortexes, session),
  setAutoSell: (session, item, keep) => ipcRenderer.invoke(Invoke.setAutoSell, session, item, keep),
  addLoop: (scope, owner, loop) => ipcRenderer.invoke(Invoke.addLoop, scope, owner, loop),
  runLoop: (session, loop, run) => ipcRenderer.invoke(Invoke.runLoop, session, loop, run),
  loopJoin: (session, loop) => ipcRenderer.invoke(Invoke.loopJoin, session, loop),
  loopLap: (session, loop) => ipcRenderer.invoke(Invoke.loopLap, session, loop),
  loopThrough: (session, mapFirst) => ipcRenderer.invoke(Invoke.loopThrough, session, mapFirst),
  getWalk: (session) => ipcRenderer.invoke(Invoke.getWalk, session),
  getAutomation: (session) => ipcRenderer.invoke(Invoke.getAutomation, session),
  listExtensions: () => ipcRenderer.invoke(Invoke.listExtensions),
  extensionAction: (session, name, action, args) =>
    ipcRenderer.invoke(Invoke.extensionAction, session, name, action, args),
  setTask: (session, task, on) => ipcRenderer.invoke(Invoke.setTask, session, task, on),

  listSessions: () => ipcRenderer.invoke(Invoke.listSessions),
  listProfiles: () => ipcRenderer.invoke(Invoke.listProfiles),
  loadProfile: (id) => ipcRenderer.invoke(Invoke.loadProfile, id),
  unloadProfile: (id, force) => ipcRenderer.invoke(Invoke.unloadProfile, id, force),
  attach: (session) => ipcRenderer.invoke(Invoke.attach, session),
  detach: (session) => ipcRenderer.invoke(Invoke.detach, session),
  backscrollPage: (session, lines) => ipcRenderer.invoke(Invoke.backscrollPage, session, lines),
  talkPage: (session, before) => ipcRenderer.invoke(Invoke.talkPage, session, before),
  popOut: (session) => ipcRenderer.invoke(Invoke.popOut, session),
  reorderSessions: (order) => ipcRenderer.invoke(Invoke.reorderSessions, order),
  popIn: (session) => ipcRenderer.invoke(Invoke.popIn, session),
  raiseWindowOf: (session) => ipcRenderer.invoke(Invoke.raiseWindowOf, session),
  gatherWindows: () => ipcRenderer.invoke(Invoke.gatherWindows),
  raiseWindow: () => ipcRenderer.invoke(Invoke.raiseWindow),

  getConfig: () => ipcRenderer.invoke(Invoke.getConfig),
  getInternal: () => ipcRenderer.invoke(Invoke.getInternal),
  getUpdate: () => ipcRenderer.invoke(Invoke.getUpdate),
  getApi: () => ipcRenderer.invoke(Invoke.getApi),
  setApiPassword: (password) => ipcRenderer.invoke(Invoke.setApiPassword, password),
  checkForUpdate: () => ipcRenderer.invoke(Invoke.checkForUpdate),
  chooseUpdate: (use) => ipcRenderer.invoke(Invoke.chooseUpdate, use),
  restartForUpdate: () => ipcRenderer.invoke(Invoke.restartForUpdate),
  revealConfig: () => ipcRenderer.invoke(Invoke.revealConfig),
  revealProfiles: () => ipcRenderer.invoke(Invoke.revealProfiles),
  revealServers: () => ipcRenderer.invoke(Invoke.revealServers),
  revealLogs: () => ipcRenderer.invoke(Invoke.revealLogs),
  browseHome: (target) => ipcRenderer.invoke(Invoke.browseHome, target),
  copyText: (text: string) => ipcRenderer.invoke(Invoke.copyText, text),
  copyImage: (png: string) => ipcRenderer.invoke(Invoke.copyImage, png),
  pasteText: () => ipcRenderer.invoke(Invoke.pasteText),

  saveProfile: (id, draft) => ipcRenderer.invoke(Invoke.saveProfile, id, draft),
  createProfile: (id, draft) => ipcRenderer.invoke(Invoke.createProfile, id, draft),
  sharedSettings: (session) => ipcRenderer.invoke(Invoke.sharedSettings, session),
  saveSharedSettings: (session, draft) =>
    ipcRenderer.invoke(Invoke.saveSharedSettings, session, draft),
  deleteProfile: (id) => ipcRenderer.invoke(Invoke.deleteProfile, id),
  saveServer: (previousName, draft) => ipcRenderer.invoke(Invoke.saveServer, previousName, draft),
  deleteServer: (name) => ipcRenderer.invoke(Invoke.deleteServer, name),
  settingsSnapshot: () => ipcRenderer.invoke(Invoke.settingsSnapshot),
  chooseRealm: () => ipcRenderer.invoke(Invoke.chooseRealm),
  exportCharacter: (id, password) => ipcRenderer.invoke(Invoke.exportCharacter, id, password),
  chooseCharacterFile: () => ipcRenderer.invoke(Invoke.chooseCharacterFile),
  forgetServerKey: (host, port) => ipcRenderer.invoke(Invoke.forgetServerKey, host, port),
  importCharacter: (file) => ipcRenderer.invoke(Invoke.importCharacter, file),
  searchRooms: (session, query) => ipcRenderer.invoke(Invoke.searchRooms, session, query),
  mobNames: (session) => ipcRenderer.invoke(Invoke.mobNames, session),
  worldInfo: (session) => ipcRenderer.invoke(Invoke.worldInfo, session),
  realmWorld: (host, port) => ipcRenderer.invoke(Invoke.realmWorld, host, port),
  questBook: (session) => ipcRenderer.invoke(Invoke.questBook, session),
  questErrand: (session, step) =>
    ipcRenderer.invoke(Invoke.questErrand, session, step.block, step.to),
  questPlan: (session, step, marked) =>
    ipcRenderer.invoke(Invoke.questPlan, session, step.block, step.to, marked),
  questRun: (session, step, marked, party) =>
    ipcRenderer.invoke(Invoke.questRun, session, step.block, step.to, marked, [...party]),
  questReach: (session, marks) => ipcRenderer.invoke(Invoke.questReach, session, marks),
  gearChoices: (session) => ipcRenderer.invoke(Invoke.gearChoices, session),
  gearBlessItems: (session) => ipcRenderer.invoke(Invoke.gearBlessItems, session),
  gearScrolls: (session) => ipcRenderer.invoke(Invoke.gearScrolls, session),
  gearPlan: (session, picks) => ipcRenderer.invoke(Invoke.gearPlan, session, picks),
  gearTrip: (session, picks, run) => ipcRenderer.invoke(Invoke.gearTrip, session, picks, run),
  gearStop: (session) => ipcRenderer.invoke(Invoke.gearStop, session),
  sellChoices: (session) => ipcRenderer.invoke(Invoke.sellChoices, session),
  sellPlan: (session, picks) => ipcRenderer.invoke(Invoke.sellPlan, session, picks),
  sellRun: (session, picks) => ipcRenderer.invoke(Invoke.sellRun, session, picks),
  sellStop: (session) => ipcRenderer.invoke(Invoke.sellStop, session),
  questStop: (session) => ipcRenderer.invoke(Invoke.questStop, session),
  weeklyPlan: (session, name) => ipcRenderer.invoke(Invoke.weeklyPlan, session, name),
  weeklyRun: (session, name, party) =>
    ipcRenderer.invoke(Invoke.weeklyRun, session, name, [...party]),
  localMap: (session, map, room, ask) =>
    ipcRenderer.invoke(Invoke.localMap, session, map, room, ask),
  gameMap: (session, ask) => ipcRenderer.invoke(Invoke.gameMap, session, ask),
  roomBrief: (session, map, room) => ipcRenderer.invoke(Invoke.roomBrief, session, map, room),
  slotGear: (session, slot) => ipcRenderer.invoke(Invoke.slotGear, session, slot),
  chosenWords: (session) => ipcRenderer.invoke(Invoke.chosenWords, session),
  blessingChoice: (session) => ipcRenderer.invoke(Invoke.blessingChoice, session),
  huntRealm: (session) => ipcRenderer.invoke(Invoke.huntRealm, session),
  huntEvaluate: (session, ask) => ipcRenderer.invoke(Invoke.huntEvaluate, session, ask),
  huntSwaps: (session, ask) => ipcRenderer.invoke(Invoke.huntSwaps, session, ask),
  huntSearch: (session, ask) => ipcRenderer.invoke(Invoke.huntSearch, session, ask),
  huntScore: (session, ask) => ipcRenderer.invoke(Invoke.huntScore, session, ask),
  huntSearchAll: (session, ask) => ipcRenderer.invoke(Invoke.huntSearchAll, session, ask),
  huntSave: (session, saved) => ipcRenderer.invoke(Invoke.huntSave, session, saved),
  trainers: (session) => ipcRenderer.invoke(Invoke.trainers, session),
  banks: (session) => ipcRenderer.invoke(Invoke.banks, session),
  supplyCounters: (session) => ipcRenderer.invoke(Invoke.supplyCounters, session),
  nearestPlaces: (session, kind) => ipcRenderer.invoke(Invoke.nearestPlaces, session, kind),
  itemsServing: (session) => ipcRenderer.invoke(Invoke.itemsServing, session),
  wards: (session) => ipcRenderer.invoke(Invoke.wards, session),
  invokeChoices: (session) => ipcRenderer.invoke(Invoke.invokeChoices, session),
  gearSetChoices: (session) => ipcRenderer.invoke(Invoke.gearSetChoices, session),
  draftLoop: (session, rooms) => ipcRenderer.invoke(Invoke.draftLoop, session, rooms),
  importMegamud: (session, files) => ipcRenderer.invoke(Invoke.importMegamud, session, files),
  editableLoops: (session) => ipcRenderer.invoke(Invoke.editableLoops, session),
  openLoop: (session, loop) => ipcRenderer.invoke(Invoke.openLoop, session, loop),
  wearer: (session) => ipcRenderer.invoke(Invoke.wearer, session),
  lookup: (session, query) => ipcRenderer.invoke(Invoke.lookup, session, query),
  forget: (session, discovery) => ipcRenderer.invoke(Invoke.forget, session, discovery),
  forgetFind: (session, find) => ipcRenderer.invoke(Invoke.forgetFind, session, find),
  forgetCharacter: (session) => ipcRenderer.invoke(Invoke.forgetCharacter, session),
  answerLowLives: (session, answer) => ipcRenderer.invoke(Invoke.answerLowLives, session, answer),
  resetStats: (session) => ipcRenderer.invoke(Invoke.resetStats, session),
  names: (session) => ipcRenderer.invoke(Invoke.names, session),
  ask: (session, command) => ipcRenderer.invoke(Invoke.ask, session, command),
  locate: (session) => ipcRenderer.invoke(Invoke.locate, session),
  gear: (session, action, item) => ipcRenderer.invoke(Invoke.gear, session, action, item),
  terminalAct: (session, action) => ipcRenderer.invoke(Invoke.terminalAct, session, action),
  askRemote: (session, who, name) => ipcRenderer.invoke(Invoke.askRemote, session, who, name),

  onData: (handler) => subscribe(Push.data, handler),
  onMarks: (handler) => subscribe(Push.marks, handler),
  onState: (handler) => subscribe(Push.state, handler),
  onTelnet: (handler) => subscribe(Push.telnet, handler),
  onLine: (handler) => subscribe(Push.line, handler),
  onDebug: (handler) => subscribe(Push.debug, handler),
  onBlock: (handler) => subscribe(Push.block, handler),
  onCharacter: (handler) => subscribe(Push.character, handler),
  onPlayers: (handler) => subscribe(Push.players, handler),
  onPortrait: (handler) => subscribe(Push.portrait, handler),
  onShares: (handler) => subscribe(Push.shares, handler),
  onRoomArt: (handler) => subscribe(Push.roomArt, handler),
  onWalk: (handler) => subscribe(Push.walk, handler),
  onLoop: (handler) => subscribe(Push.loop, handler),
  onAutomation: (handler) => subscribe(Push.automation, handler),
  onVerdict: (handler) => subscribe(Push.verdict, handler),
  onAsks: (handler) => subscribe(Push.asks, handler),
  onStatsBase: (handler) => subscribe(Push.statsBase, handler),
  onNotice: (handler) => subscribe(Push.notice, handler),
  onSessions: (handler) => subscribe(Push.sessions, handler),
  onProfiles: (handler) => subscribe(Push.profiles, handler),
  onLearned: (handler) => subscribe(Push.learned, handler),
  onFinds: (handler) => subscribe(Push.finds, handler),
  onShops: (handler) => subscribe(Push.shops, handler),
  onCharacterReset: (handler) => subscribe(Push.characterReset, handler),
  onLowLives: (handler) => subscribe(Push.lowLives, handler),
  onQuestSaid: (handler) => subscribe(Push.questSaid, handler),
  onQuestRun: (handler) => subscribe(Push.questRun, handler),
  onWeeklies: (handler) => subscribe(Push.weeklies, handler),
  onGearTrip: (handler) => subscribe(Push.gearTrip, handler),
  onSellRun: (handler) => subscribe(Push.sellRun, handler),
  onPartyHold: (handler) => subscribe(Push.partyHold, handler),
  onPills: (handler) => subscribe(Push.pills, handler),
  onBossDue: (handler) => subscribe(Push.bossDue, handler),
  onBosses: (handler) => subscribe(Push.bosses, handler),
  onHuntSearch: (handler) => subscribe(Push.huntSearch, handler),
  onConfig: (handler) => subscribe(Push.config, handler),
  onInternal: (handler) => subscribe(Push.internal, handler),
  onUpdate: (handler) => subscribe(Push.update, handler),
  onApi: (handler) => subscribe(Push.api, handler)
};

contextBridge.exposeInMainWorld('mudengineWire', api);
