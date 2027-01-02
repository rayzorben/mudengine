/**
 * Which settings govern each decision the client makes on its own (todo 118).
 *
 * One home for the fact: each kind is recorded with the line it reports in
 * the capture, and the table says what setting or rule stands behind it.
 * Every decision is also under the master switch,
 * `automation.enabled`, which no entry repeats. See `mudengine-automation`.
 */
import type { AppConfig, Server } from './config';
import type { Loop, LoopStop } from './loops';
import type { Brief } from './pills';
import type { Profile } from './profiles';

/** A value a path stops at: a scalar or a list. */
type Stop = string | number | boolean | null | readonly unknown[];

/**
 * Every dotted path into `T`, four levels deep at most. A map keyed by the
 * player's own words (`aliases`) is a stop too: its keys are not settings.
 */
type PathsOf<T, Depth extends readonly unknown[] = []> = Depth['length'] extends 4
  ? never
  : {
      [K in keyof T & string]: T[K] extends Stop
        ? K
        : string extends keyof T[K]
          ? K
          : T[K] extends object
            ? K | `${K}.${PathsOf<T[K], [...Depth, unknown]>}`
            : K;
    }[keyof T & string];

/** A setting a decision reads: in the options or character file, a realm's file, a loop's file. */
export type SettingPath =
  | `automation.${PathsOf<AppConfig['automation']>}`
  | `connection.login.${PathsOf<AppConfig['connection']['login']>}`
  | keyof Pick<AppConfig, 'extensions' | 'filters'>
  | `art.${keyof AppConfig['art']}`
  | `profile.${keyof Pick<Profile, 'lowLives' | 'autoReconnect' | 'reconnectTries' | 'locate'>}`
  | 'profile.login.enabled'
  | 'profile.login.learn'
  | `server.${keyof Pick<Server, 'login' | 'hangPenalties' | 'fleeGoto' | 'lootboxes'>}`
  | `loop.${keyof Pick<Loop, 'stops' | 'bounce' | 'avoid' | 'byRefill'> | Exclude<keyof LoopStop, 'room'>}`;

/**
 * The settings behind a decision, or why it has none and since when
 * (`exempt`): a rule the server enforces, the client's own bookkeeping, a
 * timeout, or a command the player started.
 */
export type DecisionSettings =
  readonly [SettingPath, ...SettingPath[]] | { readonly exempt: string; readonly since: string };

export const DECISION_SETTINGS = {
  // Combat
  'attack-master-switch': ['automation.combat.retaliate', 'automation.combat.engage'],
  'mortally-wounded-stop': {
    exempt: 'the server lets a mortally wounded character do nothing',
    since: '2026-10-13'
  },
  'hit-back': [
    'automation.combat.retaliate',
    'automation.combat.mobRules',
    'automation.combat.maxMonsterExperience',
    'automation.combat.maxTargetHealth'
  ],
  'hit-back-pick': ['automation.combat.mobRules'],
  'broken-fight-owed': {
    exempt: 'bookkeeping: the fight the server broke off is still owed',
    since: '2026-10-13'
  },
  'combat-off-read': {
    exempt: 'a record of which command a *Combat Off* answered; nothing is sent for it',
    since: '2027-01-02'
  },
  'assist-leader': ['automation.party.assistLeader'],
  'defend-party': ['automation.party.defendParty'],
  'attack-last': ['automation.party.attackLast'],
  'silent-fight': {
    exempt: 'the server says the fight is on and the character never swings',
    since: '2027-01-02'
  },
  'engage-gate': [
    'automation.combat.engage',
    'automation.combat.maxMobs',
    'automation.combat.minMobs',
    'automation.combat.mobRules'
  ],
  'typed-break': {
    exempt: 'the player typed break, and a move or a typed attack releases it',
    since: '2026-10-13'
  },
  'row-stance': ['automation.combat.mobRules'],
  'polite-claim': ['automation.combat.politeAttacks', 'automation.combat.mobRules'],
  'costly-refuse': ['automation.combat.attackCostly'],
  'cannot-hurt': {
    exempt: 'the server says the wielded weapon cannot hurt it',
    since: '2026-10-13'
  },
  'weapon-swap': ['automation.combat.swapWeapons'],
  'row-weapon': ['automation.combat.mobRules', 'automation.combat.smashWeapon'],
  'realm-avoid': ['automation.combat.mobRules'],
  'fled-from': ['automation.combat.fledLevels', 'automation.combat.fledForgetMinutes'],
  'exp-cap': ['automation.combat.maxMonsterExperience'],
  'hp-cap': ['automation.combat.maxTargetHealth'],
  'row-not-hostile': ['automation.combat.mobRules', 'automation.combat.engage'],
  'uncertain-hostility': ['automation.combat.engage'],
  'not-hostile': ['automation.combat.engage'],
  'planned-fight': {
    exempt: 'the player chose the detour or quest that names the monster',
    since: '2026-10-13'
  },
  'guarded-refuse': ['automation.combat.mobRules'],
  'attack-target': ['automation.combat.mobRules'],
  'engage-cooldown': {
    exempt: 'a timeout against attacking one monster twice in a round',
    since: '2026-10-13'
  },
  'boss-flag': {
    exempt:
      'the server refuses an attack, and a heal on anyone else, beside a boss the character is flagged for',
    since: '2026-12-10'
  },
  opener: ['automation.combat.opener', 'automation.combat.mobRules'],
  'attack-verb': ['automation.combat.attack'],
  'spell-opener': ['automation.spells.attack', 'automation.spells.autoChoose'],
  'attack-spell': [
    'automation.spells.attack',
    'automation.spells.attackFallback',
    'automation.spells.attackThird',
    'automation.spells.autoChoose',
    'automation.spells.attackCasts',
    'automation.spells.fallbackCasts',
    'automation.spells.thirdCasts',
    'automation.spells.attackMinMana',
    'automation.spells.fallbackMinMana',
    'automation.spells.thirdMinMana',
    'automation.spells.minMana',
    'automation.spells.killConfidence',
    'automation.combat.mobRules'
  ],
  'auto-choose-spell': [
    'automation.spells.autoChoose',
    'automation.spells.attackCasts',
    'automation.spells.attackMinMana',
    'automation.spells.minMana',
    'automation.spells.killConfidence'
  ],
  'spell-held-melee': ['automation.spells.attack', 'automation.combat.attack'],
  'drain-standin': [
    'automation.spells.drain',
    'automation.spells.areaDrain',
    'automation.spells.drainBelow',
    'automation.spells.drainTo',
    'automation.spells.autoChoose'
  ],
  'room-spell': [
    'automation.spells.areaAttack',
    'automation.spells.areaMinMobs',
    'automation.spells.areaMinMana',
    'automation.spells.minMana',
    'automation.spells.areaCasts',
    'automation.spells.autoChoose'
  ],
  'room-precast': [
    'automation.spells.areaPrecast',
    'automation.spells.areaMinMobs',
    'automation.spells.areaMinMana'
  ],
  'room-debuff-first': ['automation.spells.autoChoose', 'automation.combat.mobRules'],
  'round-change': ['automation.spells.attack', 'automation.combat.attack'],
  'break-area': {
    exempt: 'the server keeps casting a repeating room spell until break',
    since: '2026-10-13'
  },
  'cast-round-gate': { exempt: 'the server allows one cast a round', since: '2026-10-13' },
  'room-refresh': ['automation.combat.refreshRounds'],
  'arrival-reread': {
    exempt: 'bookkeeping: an unknown hostility is read before it is fought',
    since: '2026-10-13'
  },
  'hide-sneak': ['automation.combat.hideForOpener', 'automation.combat.opener'],
  search: ['automation.search.enabled', 'automation.search.tries'],
  'search-unseen': ['automation.search.enabled'],
  'unlisted-searcher': {
    exempt: 'a safety look at a player the room did not list',
    since: '2026-10-13'
  },
  'backstab-hands': {
    exempt: 'bookkeeping: what was in hand goes back after a backstab',
    since: '2026-10-13'
  },
  // Recovery
  'rest-health': [
    'automation.health.restBelow',
    'automation.health.restTo',
    'automation.combat.mobRules'
  ],
  'med-mana': [
    'automation.health.restBelowMana',
    'automation.health.restToMana',
    'automation.health.useMeditate'
  ],
  'med-before-rest': [
    'automation.health.meditateFirst',
    'automation.health.restToMana',
    'automation.health.restBelow',
    'automation.health.restTo'
  ],
  'rest-for-mana': [
    'automation.health.restBelowMana',
    'automation.health.restToMana',
    'automation.health.useMeditate'
  ],
  'rest-med-switch': [
    'automation.health.meditateFirst',
    'automation.health.useMeditate',
    'automation.health.restBelow',
    'automation.health.restBelowMana',
    'automation.health.restToMana'
  ],
  'rest-idle': [
    'automation.health.restBelow',
    'automation.health.restBelowMana',
    'automation.health.useMeditate',
    'automation.health.meditateFirst'
  ],
  'rest-for-members': ['automation.party.manageParty', 'automation.health.restTo'],
  'rest-with-leader': ['automation.party.restWithLeader', 'automation.health.useMeditate'],
  'rest-away': ['automation.health.restNextDoor', 'automation.health.restNextDoorMinutes'],
  'rest-away-back': ['automation.health.restNextDoor'],
  'rest-away-back-dropped': ['automation.health.restNextDoor'],
  'leave-harm': ['automation.safety.leaveHarm.enabled'],
  'rest-spell': ['automation.health.restSpell'],
  'auto-rest-back': ['automation.health.autoRest'],
  'heal-self': [
    'automation.spells.castOrder',
    'automation.spells.heal',
    'automation.spells.healBelow',
    'automation.spells.healBelowInCombat',
    'automation.spells.healTo',
    'automation.spells.autoChooseHeal',
    'automation.spells.healUrgency',
    'automation.spells.healMinMana',
    'automation.spells.healMinManaInCombat'
  ],
  'heal-party': [
    'automation.spells.castOrder',
    'automation.spells.healParty',
    'automation.spells.healPartyWith',
    'automation.spells.healBelow',
    'automation.spells.healBelowInCombat',
    'automation.spells.autoChooseHeal',
    'automation.spells.healUrgency',
    'automation.spells.healMinMana',
    'automation.spells.healMinManaInCombat'
  ],
  'emergency-heal': [
    'automation.spells.castOrder',
    'automation.spells.emergencyRounds',
    'automation.spells.emergencyBelow'
  ],
  'heal-over-time': ['automation.spells.autoChooseHeal'],
  'heal-request': [
    'automation.spells.healBelow',
    'automation.spells.healParty',
    'automation.spells.healPartyWith',
    'automation.spells.autoChooseHeal'
  ],
  'cure-self': [
    'automation.spells.castOrder',
    'automation.spells.cures',
    'automation.spells.autoChoose',
    'automation.spells.minMana'
  ],
  'cure-party': [
    'automation.spells.castOrder',
    'automation.spells.healParty',
    'automation.spells.cures',
    'automation.spells.minMana'
  ],
  potion: ['automation.health.potions'],
  bless: [
    'automation.spells.castOrder',
    'automation.spells.autoBless',
    'automation.spells.blessings',
    'automation.spells.autoChooseBlessings',
    // What Auto-Choose Bless Spells weighs: its choice is on the Spells page, not a console line.
    'automation.spells.blessMinGain',
    'automation.spells.blessHealReserve',
    'automation.spells.blessSwapCommandsPerHour',
    'automation.combat.safeOddsAbove',
    'automation.spells.armourSpells',
    'automation.spells.armourMinMana'
  ],
  'bless-armour': ['automation.spells.armourSpells', 'automation.spells.armourMinMana'],
  'bless-waits-rest': ['automation.spells.blessings'],
  'bless-waits-health': ['automation.spells.blessings'],
  'bless-expired-notify': ['automation.spells.notifyPartyOnWearOff'],
  'invoke-item': ['automation.spells.invokeItems', 'automation.spells.invokeWith'],
  'mana-floor': [
    'automation.spells.minMana',
    'automation.spells.healMinMana',
    'automation.spells.healMinManaInCombat'
  ],
  rules: ['automation.rules'],
  event: ['automation.events'],
  // Safety
  'hang-up': [
    'automation.safety.hangUp.enabled',
    'automation.safety.hangUp.belowHealth',
    'automation.safety.hangUp.onPlayerInRoom',
    'automation.safety.hangUp.penalties',
    'automation.safety.hangUp.afterRunSeconds',
    'automation.combat.mobRules',
    'server.hangPenalties'
  ],
  'hang-up-naked': ['automation.safety.hangUp.whenNaked', 'automation.safety.hangUp.nakedMargin'],
  'hang-up-pvp': ['automation.safety.pvp.action'],
  'pvp-run': ['automation.safety.pvp.action', 'automation.safety.retreat.cooldownMs'],
  'pvp-gang': ['automation.safety.pvp.notifyGang'],
  'run-away': [
    'automation.safety.retreat.enabled',
    'automation.safety.retreat.belowHealth',
    'automation.safety.retreat.belowMana',
    'automation.safety.retreat.whenOutnumbered',
    'automation.safety.retreat.cooldownMs',
    'automation.combat.mobRules'
  ],
  'run-direction': {
    exempt: 'a fixed order, each way out safer than the next; how far to run is retreat.strategy',
    since: '2026-10-13'
  },
  'run-open-door': ['automation.movement.openDoors', 'automation.movement.openTries'],
  'run-to-room': ['automation.safety.retreat.strategy', 'automation.safety.retreat.safeHavenRoom'],
  teleport: [
    'automation.safety.fleeGoto.enabled',
    'automation.safety.fleeGoto.belowHealth',
    'automation.safety.fleeGoto.command',
    'automation.safety.fleeGoto.resume',
    'automation.safety.fleeGoto.inParty',
    'automation.safety.retreat.belowHealth',
    'server.fleeGoto'
  ],
  'panic-call': ['automation.party.sayPanic'],
  'death-summons': {
    exempt: 'bookkeeping: a summoning monster leaves its summons on the floor',
    since: '2026-10-13'
  },
  'low-lives': ['profile.lowLives'],
  reconnect: ['profile.autoReconnect', 'profile.reconnectTries'],
  'link-dead': {
    exempt: 'a timeout: a socket silent after a command is dead',
    since: '2026-10-13'
  },
  'realm-penalty': ['server.hangPenalties'],
  // Gear and loot
  'loot-coins': [
    'automation.loot.coins',
    'automation.loot.coinKinds',
    'automation.loot.stopAtGrade'
  ],
  'loot-hidden-coins': ['automation.loot.coins', 'automation.loot.coinKinds'],
  'loot-listed': ['automation.loot.items', 'automation.loot.maxEncumbrance'],
  'loot-stocking': [
    'automation.supplies.enabled',
    'automation.supplies.items',
    'automation.loot.maxEncumbrance'
  ],
  'loot-upgrade': ['automation.loot.upgrades'],
  'loot-worth': ['automation.loot.minPrice', 'automation.loot.maxEncumbrance'],
  'loot-not-resting': {
    exempt: 'the server stands a resting character up for a get',
    since: '2026-10-13'
  },
  'coin-discard': ['automation.loot.discardKinds'],
  'loot-convert': ['automation.loot.convertWith', 'automation.loot.convertAt'],
  'floor-after-kill': [
    'automation.loot.items',
    'automation.loot.minPrice',
    'automation.loot.upgrades',
    'automation.supplies.enabled'
  ],
  'gear-weighing': ['automation.loot.gearWeights', 'automation.combat.attack'],
  'gear-weakest-worn': ['automation.loot.gearWeights'],
  'floor-gear-check': {
    exempt: 'an item that cannot be told apart or worn is no upgrade',
    since: '2026-10-13'
  },
  'floor-gear-refuse': ['automation.gear.enabled', 'automation.gear.sets'],
  'found-gear-wear': ['automation.loot.upgrades', 'automation.loot.gearWeights'],
  'gear-set-overlay': ['automation.gear.enabled', 'automation.gear.sets'],
  'gear-set-wear': ['automation.gear.enabled', 'automation.gear.sets'],
  'gear-swap-dropped': [
    'automation.gear.enabled',
    'automation.gear.sets',
    'automation.gear.resists'
  ],
  'backstab-weapon': ['automation.gear.enabled', 'automation.combat.opener'],
  'reach-wield': { exempt: 'the attack chosen needs the weapon in hand', since: '2026-10-13' },
  'off-round-use': ['automation.gear.offRound.item', 'automation.gear.offRound.everyRounds'],
  'place-gear': ['automation.gear.resists', 'automation.gear.resistMinSaved'],
  'swap-back-check': {
    exempt: 'bookkeeping: says when a bless swap left the wrong weapon in hand',
    since: '2026-10-13'
  },
  'restore-gear': { exempt: 'the player asked for the saved gear back', since: '2026-10-13' },
  'reequip-on-recover': ['automation.movement.reequipOnRecover'],
  'collect-lootbox': ['server.lootboxes'],
  'take-floor': ['automation.remotes.maxGets'],
  'gear-recovery-strip': ['automation.movement.recoverGear'],
  'gear-recovery-bounds': [
    'automation.movement.recoverGearFloor',
    'automation.movement.recoverGearTries'
  ],
  'gear-recovery-take': ['automation.movement.recoverGear'],
  'gear-lock-release': ['automation.movement.gearLockHours'],
  'death-pile-take': ['automation.movement.takeDeathPile'],
  'drop-junk': [
    'automation.drop.enabled',
    'automation.drop.items',
    'automation.drop.whenEncumbered'
  ],
  'drop-worthless': ['automation.drop.worthless', 'automation.drop.enabled'],
  'drop-quest-keep': ['automation.drop.keepQuestItems'],
  'drop-raft': ['automation.drop.raftToSneak', 'automation.drop.raftBeforeLoop'],
  'sell-listed': ['automation.sell.items'],
  'outgrown-pick': ['automation.outgrown.enabled', 'automation.loot.gearWeights'],
  'outgrown-kept': ['automation.supplies.items', 'automation.gear.sets'],
  'outgrown-rarity': ['automation.outgrown.keepRare'],
  'outgrown-way': [
    'automation.outgrown.enabled',
    'automation.outgrown.ganghouseRoom',
    'automation.outgrown.stashFromCopper',
    'automation.outgrown.sellFromCopper'
  ],
  'ganghouse-open': ['automation.outgrown.ganghouseRoom'],
  // Started only when an extension asks, so its switch governs them.
  'sell-trip': ['extensions'],
  'stash-fetch': ['extensions'],
  'chest-read': {
    exempt: 'the player typed the open, and its listing is part of that command',
    since: '2026-10-13'
  },
  'item-charges-look': ['automation.asks.itemUses', 'automation.asks.itemUsesMinutes'],
  'auto-deposit': [
    'automation.banking.autoDeposit',
    'automation.banking.depositThresholdCopper',
    'automation.banking.keepCopper',
    'automation.banking.bank'
  ],
  withdraw: ['automation.supplies.enabled', 'automation.supplies.cashBuffer'],
  'supplies-short': ['automation.supplies.enabled', 'automation.supplies.items'],
  'supplies-buy': ['automation.supplies.items'],
  'supplies-bank': ['automation.supplies.enabled', 'automation.supplies.cashBuffer'],
  'supplies-surplus': ['automation.supplies.items'],
  'supply-counter': ['automation.supplies.items', 'automation.supplies.dearerSteps'],
  'supply-found': ['automation.supplies.items'],
  'gear-trip': { exempt: 'the player started the trip', since: '2026-10-13' },
  'gear-upgrades': ['automation.loot.gearWeights'],
  'best-in-slot': ['automation.loot.gearWeights', 'automation.gear.offersPerSlot'],
  'gear-worth': ['automation.loot.gearWeights'],
  'cash-run': { exempt: 'the player started the run', since: '2026-10-13' },
  'sale-on-the-way': [
    'automation.supplies.items',
    'automation.gear.sets',
    'automation.outgrown.sellDetour',
    'automation.outgrown.sellFromCopper',
    'automation.outgrown.stashFromCopper',
    'automation.outgrown.keepRare'
  ],
  'pack-after': {
    exempt: 'bookkeeping: a give or take in a script changed the inventory',
    since: '2026-10-13'
  },
  // Walking, loops and detours
  'walk-start-refuse': {
    exempt: 'a route that cannot start is refused, never guessed',
    since: '2026-10-13'
  },
  'walk-step': { exempt: 'the server answers one step at a time', since: '2026-10-13' },
  'walk-chosen-way': {
    exempt: 'the player chose this route, and a replan joins it again',
    since: '2026-12-23'
  },
  'walk-sneak': ['automation.movement.sneak'],
  'sneak-followed': ['automation.movement.sneak'],
  'walk-chance-try': ['automation.movement.chanceTries'],
  'walk-fare': ['automation.movement.fareShare'],
  'walk-off-round': ['automation.movement.runBetweenRounds'],
  'walk-quarry-hold': {
    exempt: 'bookkeeping: the monster it means to fight is here',
    since: '2026-10-13'
  },
  'walk-nudge': ['automation.walk.stepTimeoutMs'],
  'walk-timeout-stop': ['automation.walk.stepTimeoutMs'],
  'walk-wrong-room': {
    exempt: 'an ambiguous room is reported, never guessed',
    since: '2026-10-13'
  },
  'walk-dark-stop': { exempt: 'a dark room cannot be placed, never guessed', since: '2026-10-13' },
  'walk-dark-hold': ['automation.movement.provideLight'],
  'walk-light-blessing': ['automation.spells.blessings', 'automation.spells.invokeWith'],
  'walk-follow-settle': { exempt: "a timeout: the leader's move lands first", since: '2026-10-13' },
  'walk-sneak-after-fight': ['automation.party.sneakWaitMs'],
  'walk-teleport-hold': ['automation.safety.fleeGoto.enabled'],
  'walk-teleport-break': {
    exempt: 'stock MajorMUD refuses a teleport while the attack is on',
    since: '2026-12-20'
  },
  'walk-step-overtaken': {
    exempt: 'another move went out before the step did',
    since: '2026-12-30'
  },
  'walk-refusal-unsent': {
    exempt: 'the refusal answers a move this walk did not send',
    since: '2026-12-14'
  },
  'walk-step-taken-back': {
    exempt: 'a monster came into the room before the step went',
    since: '2026-12-07'
  },
  'walk-player-took-over': { exempt: 'the player typed a move', since: '2026-10-13' },
  'walk-fight-hold': [
    'automation.combat.retaliate',
    'automation.combat.engage',
    'automation.combat.mobRules'
  ],
  'walk-rest-hold': [
    'automation.health.autoRest',
    'automation.health.restBelow',
    'automation.health.restTo',
    'automation.health.restBelowMana',
    'automation.health.restToMana'
  ],
  'walk-trap-rest': ['automation.health.restBeforeTraps', 'automation.party.waitMinutes'],
  'walk-affliction-hold': [
    'automation.movement.walkWhileBlind',
    'automation.movement.walkWhilePoisoned',
    'automation.movement.walkWhileConfused'
  ],
  'walk-move-unanswered': ['automation.walk.stepTimeoutMs'],
  'door-open': ['automation.movement.openDoors', 'automation.movement.openTries'],
  'door-pick': [
    'automation.movement.pickLocks',
    'automation.movement.pickTries',
    'automation.movement.pickMargin'
  ],
  'door-bash': [
    'automation.movement.bashDoors',
    'automation.movement.bashTries',
    'automation.movement.bashMargin',
    'automation.health.restBelow'
  ],
  'door-stop': ['automation.movement.pickLocks', 'automation.movement.bashDoors'],
  'hidden-search': ['automation.movement.searchHidden'],
  'lever-pull': ['automation.movement.pullLevers', 'automation.movement.leverTries'],
  'lever-ahead': ['automation.movement.pullLevers'],
  'trap-disarm': ['automation.movement.disarmTraps', 'automation.movement.disarmDoubt'],
  'room-command': {
    exempt: "the route needs the room's own command to go on",
    since: '2026-10-13'
  },
  'ward-use': ['automation.health.useWards'],
  'light-lit': ['automation.movement.provideLight', 'automation.movement.lightDimRooms'],
  'light-out': ['automation.movement.extinguishInLight', 'automation.movement.lightDimRooms'],
  'light-buy': [
    'automation.movement.provideLight',
    'automation.movement.buyLight',
    'automation.movement.carryLights'
  ],
  'key-pickup': ['automation.movement.collectKeys'],
  'leader-door': [
    'automation.party.helpWithDoors',
    'automation.movement.pickMargin',
    'automation.movement.bashMargin'
  ],
  'loop-advance': ['loop.stops', 'loop.bounce'],
  'loop-dwell': ['loop.linger'],
  'loop-skip-empty': ['loop.every'],
  // A refill loop's stop found empty, looked at again soon; or cleared on a leg (`StopClocks`).
  'loop-refill-empty': ['loop.byRefill', 'loop.every'],
  'loop-refill-leg': ['loop.byRefill', 'loop.every'],
  // A stop's own options (issue 11): rest up here, never rest, no fight opened, stop short.
  'loop-stop-option': ['loop.rest', 'loop.attack', 'loop.stopBefore', 'loop.commands'],
  // A leg walked through a room the loop avoids, there being no way round.
  'loop-avoid': ['loop.avoid'],
  // What a stash point hides, from the stash list and the supplies rows marked `stash`.
  'loop-stash': [
    'loop.stash',
    'automation.stash.items',
    'automation.stash.coinsUpTo',
    'automation.supplies.items'
  ],
  'loop-vitals-hold': [
    'automation.health.autoRest',
    'automation.health.restBelow',
    'automation.health.restTo',
    'automation.health.restBelowMana',
    'automation.health.restToMana'
  ],
  // And let go again, where the hold's pill goes with no line of its own.
  'loop-vitals-back': ['automation.health.restTo', 'automation.health.restToMana'],
  // The stop names the better spot within `betterSpotRadius`.
  'loop-rate-floor': [
    'automation.walk.minExpPerHour',
    'automation.walk.expRateGraceMinutes',
    'automation.hunting.betterSpotRadius'
  ],
  'loop-fail': ['automation.walk.failedLegs'],
  // A leg to or from a stop with a clock, held while its items are fetched (`LegFetch`).
  'loop-fetch': ['loop.every'],
  // A loop stopped on failed legs, tried again or left stopped (`LoopRetry`).
  'loop-retry': ['automation.walk.retryFailedLoop'],
  'loop-escape-settle': {
    exempt: 'a timeout: the run lands before the lap goes on',
    since: '2026-10-13'
  },
  'hunt-move': [
    'automation.hunting.enabled',
    'automation.hunting.radius',
    'automation.hunting.cashPerHour',
    'automation.hunting.moveMargin',
    'automation.hunting.cashExpShare',
    'automation.hunting.trivialLevelMargin'
  ],
  // What the survey leaves out is what it surveys again.
  'hunt-resurvey': ['automation.hunting.radius', 'automation.hunting.trivialLevelMargin'],
  'hunt-resume-ask': ['automation.walk.resumeAskSteps'],
  'train-level': ['automation.train.levels', 'automation.train.upTo', 'automation.train.trainer'],
  'train-stats': [
    'automation.train.stats',
    'automation.train.pick',
    'automation.train.wanted',
    'automation.train.statHorizon'
  ],
  'item-collect': { exempt: 'the player asked for the item', since: '2026-10-13' },
  'floor-collect': {
    exempt: 'a command budget: no more gets than one press of the gear button, said when it bites',
    since: '2026-10-13'
  },
  'area-search': ['automation.search.areaMaxSteps', 'automation.search.areaMaxSearches'],
  'mob-find': { exempt: 'the player asked for the monster to be found', since: '2026-10-22' },
  'look-ahead-unseen': {
    exempt: 'the player asked for each room to be looked into first',
    since: '2026-12-31'
  },
  'shop-catalog': {
    exempt: 'the player asked for every ganghouse shop to be listed',
    since: '2026-11-28'
  },
  'house-sort': {
    exempt: 'the player asked for the ganghouse they stand in to be sorted',
    since: '2026-12-05'
  },
  'quest-run': ['automation.quests.enabled', 'automation.quests.rollTries'],
  'travel-replan': {
    exempt: 'bookkeeping: the character is off the route it planned',
    since: '2026-10-13'
  },
  'party-wait': [
    'automation.party.waitBelow',
    'automation.party.waitMinutes',
    'automation.party.manageParty'
  ],
  'remote-moves': ['automation.remotes.enabled', 'automation.remotes.party'],
  // The leader asks each member what they carry against a room's spell on the way, and outfits them.
  'party-stoppers': ['automation.remotes.enabled', 'automation.remotes.party'],
  'route-forcing': [
    'automation.movement.pickLocks',
    'automation.movement.bashDoors',
    'automation.movement.searchHidden',
    'automation.movement.pullLevers',
    'automation.movement.disarmTraps'
  ],
  'route-shun': ['automation.movement.avoidRanFromMinutes'],
  'key-buy': ['automation.movement.buyKeys', 'automation.movement.buyKeysMaxGold'],
  'route-price': [
    'automation.movement.fightCost',
    'automation.movement.dangerCost',
    'automation.movement.anotherWayPenalty',
    'automation.movement.anotherWayLonger',
    'automation.movement.sysGo'
  ],
  // Party and remotes
  'remote-gate': ['automation.remotes.enabled'],
  'remote-grant': [
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party'
  ],
  'remote-refuse-standing': [
    'automation.remotes.allowRelogAndPanic',
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party'
  ],
  'remote-gangpath': ['automation.remotes.gangpath'],
  'remote-answer': ['automation.remotes.enabled'],
  'remote-do': [
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party'
  ],
  'remote-party-cmd': ['automation.party.ignoreParty'],
  'remote-item-commands': [
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party',
    'automation.remotes.maxGets'
  ],
  'remote-bank': [
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party',
    'automation.banking.bank'
  ],
  'remote-move': [
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party'
  ],
  'remote-switch': ['automation.movement.sneak'],
  'remote-wait': ['automation.party.ignoreWait', 'automation.party.manageParty'],
  'remote-barrier': [
    'automation.movement.pickTries',
    'automation.movement.bashTries',
    'automation.health.restBelow'
  ],
  'party-ask-health': ['automation.party.askHealth'],
  'party-ask-heal': ['automation.party.askForHealBelow'],
  'party-ask-cure': {
    exempt:
      'MegaMUD says @held, @blind and @diseased in a party with no setting (issue 22), and @poisoned goes with them',
    since: '2026-12-19'
  },
  'party-ask-light': ['automation.movement.provideLight'],
  'remote-light': ['automation.remotes.enabled', 'automation.remotes.party'],
  'party-update': ['automation.remotes.enabled'],
  'afk-reply': ['automation.afk.enabled', 'automation.afk.reply', 'automation.afk.afterMinutes'],
  'party-autojoin': ['automation.remotes.enabled', 'automation.remotes.autoJoin'],
  'party-invite-followup': ['automation.onPartyChange'],
  'party-autoinvite': ['automation.remotes.players'],
  'party-relay-portal': ['automation.party.relayPortals'],
  'party-rank': ['automation.party.rank'],
  'party-regroup': ['automation.party.regroupMinutes', 'automation.onPartyChange'],
  'party-comeback': ['automation.party.comebackRooms', 'automation.party.fetchMinutes'],
  'party-rejoin': ['automation.party.reinviteMinutes'],
  'party-removal': {
    exempt: 'the player took the member out of the party, or back in',
    since: '2026-12-25'
  },
  'party-removal-refused': {
    exempt: 'the player took the member out of the party, or back in, and it could not be done',
    since: '2026-12-25'
  },
  'left-behind': {
    exempt: 'the player took it off the Left Behind list, or put it back',
    since: '2026-12-27'
  },
  'held-loot': {
    exempt: 'a record of what is carried for another player, moved by a pick-up or a give',
    since: '2026-12-31'
  },
  'party-listing-clock': [
    'automation.party.parSeconds',
    'automation.party.parAfterRound',
    'automation.party.parEveryRounds',
    'automation.party.parAtLoss',
    'automation.onPartyChange'
  ],
  'party-listing-cleared': ['automation.party.parWhenCleared', 'automation.onPartyChange'],
  'party-listing-wait': [
    'automation.party.manageParty',
    'automation.health.restBelow',
    'automation.health.restBelowMana',
    'automation.party.waitBelow',
    'automation.onPartyChange'
  ],
  'party-change': ['automation.onPartyChange'],
  'follower-wait': [
    'automation.remotes.enabled',
    'automation.health.restBelow',
    'automation.health.restBelowMana'
  ],
  'sheet-report': [
    'automation.remotes.enabled',
    'automation.remotes.players',
    'automation.remotes.gang',
    'automation.remotes.party'
  ],
  // Routines and the queue
  'enter-realm-batch': ['automation.onEnterRealm'],
  'enter-realm-unread': ['automation.onEnterRealm'],
  'set-statline': ['automation.statline.control'],
  'ask-who': ['automation.asks.whoMinutes'],
  'ask-abilities': ['automation.asks.abilities'],
  'ask-spellbook': ['automation.asks.spellbook'],
  'ask-exp-table': ['automation.asks.expTable'],
  'ask-spawns': ['automation.asks.spawns'],
  'ask-sheet-buff': ['automation.asks.statsOnBuffEnding'],
  'aged-facts': [
    'automation.asks.inventoryMinutes',
    'automation.asks.statsMinutes',
    'automation.asks.expMinutes',
    'automation.asks.abilitiesMinutes'
  ],
  'stat-all': ['automation.asks.statAll'],
  'look-at-self': ['art.enabled'],
  'look-for-room-art': ['art.rooms'],
  'room-art-held': ['art.rooms'],
  'line-filtered': ['filters'],
  'gear-swap-row': {
    exempt: "a record of another player's gear lines left out of the console; nothing is sent",
    since: '2026-12-26'
  },
  'gear-habit': {
    exempt: "a record of what another player's set was seen worn for; nothing is sent",
    since: '2026-12-26'
  },
  'arrival-reread-held': {
    exempt: 'the server runs the step first, so the Enter would print the next room a second time',
    since: '2026-12-12'
  },
  'reread-shared': {
    exempt: 'the Enter already sent prints the same room, so a second one only holds the server up',
    since: '2026-12-28'
  },
  'unread-lapsed': {
    exempt: 'an echo the client did not recognise must not hold every command for good',
    since: '2026-12-28'
  },
  'look-at-player': ['automation.talk.lookAtPlayers'],
  'keep-alive': [
    'automation.idle.enabled',
    'automation.idle.afterSeconds',
    'automation.idle.command'
  ],
  'output-pause': {
    exempt: 'the game sends nothing more until a key comes, so there is nothing to choose',
    since: '2026-11-28'
  },
  'login-step': ['server.login', 'connection.login.steps', 'profile.login.enabled'],
  'login-stop': ['profile.login.enabled'],
  'login-learn': ['profile.login.learn'],
  'queue-refuse': {
    exempt: 'nothing goes out at the stat screen, offline or with automation off',
    since: '2026-10-13'
  },
  'queue-pacing': [
    'automation.pacing.window',
    'automation.pacing.minGapMs',
    'automation.pacing.ackTimeoutMs'
  ],
  'queue-typing-hold': { exempt: 'the player is typing a line', since: '2026-10-13' },
  'queue-fumble-resend': { exempt: 'the server refused a fumbled command', since: '2026-10-13' },
  'locate-ask': ['profile.locate'],
  'stale-move-probe': {
    exempt: 'a timeout: a move the server never answered',
    since: '2026-10-13'
  },
  // Extensions
  'extension-load': ['extensions'],
  'extension-lay-settings': ['extensions'],
  'extension-offer': ['extensions'],
  'extension-steer-hunt': ['extensions', 'automation.hunting.enabled'],
  'extension-trip': ['extensions']
} as const satisfies Record<string, DecisionSettings>;

/** A decision the client makes on its own. Closed: a new one is a row above. */
export type DecisionKind = keyof typeof DECISION_SETTINGS;

/**
 * Where a module says a line in the console, naming the decision it reports
 * where the client made one on its own: the capture records the kind with it.
 * With a `brief` it is shown over the console while it is true, and not printed.
 */
export type NoticeSink = (message: string, decision?: DecisionKind, brief?: Brief) => void;

export const DECISION_KINDS = Object.keys(DECISION_SETTINGS) as readonly DecisionKind[];

/**
 * Decisions written to the activity log and the capture and not printed in
 * the console (the user, 2026-12-08): the leader's wait for a sneaking member
 * is shorter than a round and was printed after nearly every fight. A line a
 * filter left out is one a minute on a board with WorldLink (2026-12-11).
 * An `sn` not sent while monsters follow comes in every room of a chase.
 * A lever fetched before its way on a loop's leg comes once a lap. A search
 * not sent in a dark room comes in every room of a dark corridor, under the
 * server's own darkness line. A bless spell that waits out a rest is one a
 * spell, under the one line printed for them all (2026-12-23). A heal over
 * time held for its health line, and one counted off the next heal, come once
 * a cast (issue 33). A gear swap taken back from the queue comes at any quick
 * change of set, between the two lines naming the sets. Another player's gear
 * swap and what they wear a set for are said by the console row itself.
 */
const RECORDED_ONLY: ReadonlySet<DecisionKind> = new Set<DecisionKind>([
  // The Off of any command, mostly a heal or bless spell in a fight: about 1,050 lines in the OCI logs (Ray, 2027-01-02).
  'combat-off-read',
  // The window that asked prints the refusal itself.
  'party-removal-refused',
  // The card the player pressed shows it.
  'left-behind',
  // The count is said on leaving the room; one line an item would be the pile twice.
  'held-loot',
  'lever-ahead',
  'walk-sneak-after-fight',
  'sneak-followed',
  'search-unseen',
  // The first room of a find is said; a dark cave would say every one.
  'look-ahead-unseen',
  'walk-teleport-hold',
  'walk-refusal-unsent',
  'walk-step-overtaken',
  'rest-away-back-dropped',
  'room-art-held',
  'line-filtered',
  'gear-swap-row',
  'gear-habit',
  'arrival-reread-held',
  'reread-shared',
  'unread-lapsed',
  'loop-refill-leg',
  'loop-vitals-back',
  // The Spells page's switch says what it does; which spells it found is for the record.
  'bless-armour',
  'bless-waits-rest',
  'bless-waits-health',
  'heal-over-time',
  'gear-swap-dropped'
]);

/** Whether a notice about `decision` is printed in the console as well as recorded. */
export function isPrinted(decision: DecisionKind | undefined): boolean {
  return decision === undefined || !RECORDED_ONLY.has(decision);
}

/** The settings behind one decision; empty where it is exempt. */
export function settingsOf(kind: DecisionKind): readonly SettingPath[] {
  const row: DecisionSettings = DECISION_SETTINGS[kind];
  return Array.isArray(row) ? (row as readonly SettingPath[]) : [];
}
