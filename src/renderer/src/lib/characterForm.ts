/**
 * The character form as a value: what each field holds while it is typed, how
 * a profile becomes one (`formOf`, `copyOf`, `emptyForm`) and how one becomes
 * the draft the file wants (`draftOf`). Pure, so the component that draws it
 * (`CharacterForm`) and the screen that owns its history share one reading.
 * The why is in `mudengine-settings`.
 */
import { asShippedWorld } from '@shared/worlds';
import type { GearSet } from '@shared/gear';
import type { AlertRule } from '@shared/notifications';
import {
  DEFAULT_CONFIG,
  DEFAULT_REALM_NAME,
  type BankingConfig,
  type EngagePolicy,
  type LootConfig,
  type PartyConfig,
  type PotionRule,
  type RewritesUiConfig,
  type SearchConfig,
  type TrainPick,
  combatCaps,
  combatChoices,
  type CombatCaps,
  type CombatChoices,
  type CombatConfig,
  GEAR_RANGES,
  QUESTS_RANGES,
  REMOTES_RANGES,
  TRAIN_RANGES,
  type GearConfig,
  spellWeights,
  type SpellWeights,
  restNextDoorMinutesOf
} from '@shared/config';
import { type DropConfig, type OutgrownConfig, type SuppliesConfig } from '@shared/packConfig';
import { huntChoices, type HuntChoices } from '@shared/huntChoices';
import { movementChoices, type MovementChoices } from '@shared/walkChoices';
import type { AsksConfig } from '@shared/asks';
import {
  DEFAULT_SAFETY,
  HANG_UP_RANGES,
  asRetreatStrategy,
  type HangUpConfig,
  type PvpAction
} from '@shared/safety';
import { int, sameJson } from '@shared/values';
import { castOrderSettings, type CastOrderSettings, type CastRow } from '@shared/castOrder';
import type { MobRule } from '@shared/mobRules';
import { asReconnectTries, DEFAULT_RECONNECT_TRIES, type ProfileAccent } from '@shared/profiles';
import type { LocateWord } from '@shared/locate';
import type { PartyRankChoice } from '@shared/partyRank';
import type { ThemePreference } from '@shared/themes';
import {
  profileIdFrom,
  type BlessingDraft,
  type CuresDraft,
  type GlobalDraft,
  type LoginStepDraft,
  type ProfileDraft,
  type SshDraft
} from '@shared/drafts';
import type { Loop } from '@shared/loops';
import type { ProfileEditable, SettingsSnapshot } from '@shared/ipc';
import { normalizeAliases } from '@shared/aliases';
import { normalizeKeys } from '@shared/keys';
import type { StreamEncoding } from '@shared/types';
import { TRAINED_ATTRIBUTES, type TrainedAttribute } from '@shared/training';
import type { RemoteGrant, RemoteName } from '@shared/remotes';
import { asLowLives, DEFAULT_LOW_LIVES } from '@shared/lives';
import { fractionOf, percentOf, shareOf, wholeOf } from './form';
import { record, type History } from './history';
import type { AttackField, AttackFieldsProps } from '../components/AttackFields';
import type {
  BlessingFieldsProps,
  BlessingSwitch,
  BlessingWeight
} from '../components/BlessingFields';
import type { DrainField, DrainFieldsProps } from '../components/DrainFields';
import type { CastOrderFieldsetProps, CastOrderValues } from '../components/CastOrderFieldset';
import type { HealField, HealFieldsProps, HealSwitch } from '../components/HealFields';
import { pairsRecord, type StatedPair } from '@shared/pairs';

/**
 * Whether a realm's `database` walks something other than the world the
 * shipped loops were recorded in. Blank follows the realm's own word, which the
 * settings screen cannot know, and is read as Paradigm's — the default.
 */
export function walksAnotherWorld(database: string): boolean {
  const stated = database.trim();
  return stated.length > 0 && asShippedWorld(stated) !== 'paradigm';
}

/** The shipped combat defaults, so a new character and the file agree. */
const DEFAULT_COMBAT = DEFAULT_CONFIG.automation.combat;
const DEFAULT_HEALTH = DEFAULT_CONFIG.automation.health;
const DEFAULT_MOVEMENT = DEFAULT_CONFIG.automation.movement;
const DEFAULT_SPELLS = DEFAULT_CONFIG.automation.spells;

/** The six wanted figures as the form holds them: strings, so a half-typed one is not a 0. */
function wantedStrings(
  wanted: Record<TrainedAttribute, string | number>
): Record<TrainedAttribute, string> {
  const out = {} as Record<TrainedAttribute, string>;
  for (const attribute of TRAINED_ATTRIBUTES) out[attribute] = String(wanted[attribute]);
  return out;
}
function wantedNumbers(wanted: Record<TrainedAttribute, string>): Record<TrainedAttribute, number> {
  const out = {} as Record<TrainedAttribute, number>;
  for (const attribute of TRAINED_ATTRIBUTES)
    out[attribute] = Number.parseInt(wanted[attribute], 10) || 0;
  return out;
}
const DEFAULT_ALERTS = DEFAULT_CONFIG.ui.alerts;

/**
 * Every section a character's own form is broken into, in the order shown.
 *
 * **MegaMUD's own tabs**, which is the point: `Options → Settings` there is
 * Combat, Health, Spells and Movement, and somebody configuring a MajorMUD
 * client has been reading those five words for twenty years. See
 * docs/terminology.md §2.2 — the realm's own vocabulary wins, then MegaMUD's,
 * then ours, and this is the middle rung.
 *
 * `Character` and `Login` are ours because MegaMUD had nothing to name: it ran
 * behind a terminal somebody else had already logged in with.
 */
export const CHARACTER_SECTIONS = [
  'profile',
  'login',
  'combat',
  'health',
  'spells',
  'party',
  'movement',
  'loot',
  'hunting',
  'gear',
  'train',
  'quests',
  'talk',
  'macros',
  'remotes',
  'alerts',
  'statline',
  'rewrites'
] as const;
export type CharacterSection = (typeof CHARACTER_SECTIONS)[number];

/** A MegaMUD character file chosen for a new character: where, and the name in it. */
export interface MegamudSource {
  file: string;
  name: string | null;
}

/** The pick, with the name MegaMUD last saw filled in where none is typed yet. */
export function megamudPatch(
  form: CharacterFields,
  megamud: MegamudSource | null
): Partial<CharacterFields> {
  const name = megamud?.name ?? null;
  return form.name === '' && name !== null ? { megamud, name } : { megamud };
}

/**
 * The form after one edit. On a new character the File Name follows the Name
 * while it is still the one the name gave, so a File Name typed by hand stays.
 */
export function edited(
  form: CharacterFields,
  change: Partial<CharacterFields>,
  creating: boolean
): CharacterFields {
  const follows =
    creating &&
    change.name !== undefined &&
    change.id === undefined &&
    form.id === profileIdFrom(form.name);
  return { ...form, ...change, ...(follows ? { id: profileIdFrom(change.name ?? '') } : {}) };
}

/** One edit of the character form, as a step of its history. */
export function withEdit(
  current: History<CharacterFields> | null,
  change: Partial<CharacterFields>,
  creating: boolean
): History<CharacterFields> | null {
  return current === null
    ? current
    : record(current, edited(current.present, change, creating), sameForm);
}

/** An SSH login with no secret typed into it. */
function untouchedSsh(login: SshDraft['login'] = 'password', username = ''): SshDraft {
  return { login, username, password: null, passphrase: null, key: null };
}

export interface CharacterFields {
  id: string;
  name: string;
  accent: ProfileAccent;
  theme: ThemePreference | '';
  autoConnect: boolean;
  autoReconnect: boolean;
  autoLogin: boolean;
  learnLogin: boolean;
  /** As typed. See `Profile.lowLives`. */
  lowLives: string;
  /** As typed. See `Profile.reconnectTries`. */
  reconnectTries: string;
  serverName: string | null;
  host: string;
  port: string;
  encoding: StreamEncoding;
  username: string;
  password: string;
  changePassword: boolean;
  ssh: SshDraft;
  /**
   * This character's own menu script, empty when it uses the server's.
   *
   * Empty is the ordinary case — the script belongs to the realm. A character
   * states one only to differ from the others on that realm, which in practice
   * means a different character slot.
   */
  login: LoginStepDraft[];
  /** This character's own locate word, null where it follows its realm (todo 811). */
  locate: LocateWord | null;
  /** A MegaMUD character file to write in when the character is created; null for none, and once it exists. */
  megamud: MegamudSource | null;
  hangUp: boolean;
  hangUpBelow: string;
  /** This character's own answer, null where it is left to the realm (todo 01). */
  hangUpPenalties: boolean | null;
  hangUpOnPlayer: boolean;
  hangUpNaked: boolean;
  /** A percentage string, like `hangUpBelow`. */
  hangUpNakedMargin: string;
  /** Seconds a hang-up waits for a run to land, as typed. */
  hangUpAfterRun: string;
  pvpNotifyGang: boolean;
  pvpAction: PvpAction;
  retreat: boolean;
  retreatBelow: string;
  /** MegaMUD's `ManaRun%`, as a percentage string like `retreatBelow`. */
  retreatBelowMana: string;
  retreatOutnumbered: string;
  retreatStrategy: string;
  retreatHaven: string;
  /** The teleport below the retreat (todo 813); an empty command follows the realm. */
  fleeGoto: boolean;
  fleeGotoBelow: string;
  fleeGotoCommand: string;
  fleeGotoResume: boolean;
  fleeGotoInParty: boolean;
  /** Stepping out of a room that takes health every tick (`automation.safety.leaveHarm`). */
  leaveHarm: boolean;
  /**
   * Auto-combat's settings, as the form holds them. Whether it runs is the
   * session's switch, never the form's (todo 20261102-1830-01).
   *
   * The three lists are one comma-separated text field each rather than a row
   * editor like the login menus. A login step is two fields that have to stay
   * paired; these are just names, and a `+`-and-`×` list for typing three words
   * into is more chrome than the thing it holds.
   */
  combatAttack: string;
  combatOpener: string;
  /** Hide (or sneak, while moving) between fights so the opener lands again. */
  combatHideForOpener: boolean;
  /** The weapon for a monster row that smashes and names none. */
  combatSmashWeapon: string;
  combatEngage: EngagePolicy;
  combatRetaliate: boolean;
  /** Leave alone a monster a stranger is already fighting — MegaMUD's PoliteAttacks. */
  combatPoliteAttacks: boolean;
  combatMaxMobs: string;
  /** Share of current health a fight may be expected to cost, as a percentage string. */
  /** Following somebody, and leading — `automation.party`. See `PartyForm`. */
  party: PartyForm;
  combatRefresh: string;
  /** The player's own rules for the realm's monsters. See `MobRuleList`. */
  combatMobRules: MobRule[];
  combatMinMobs: string;
  /** The health and exp caps, held whole as the file has them. */
  combatCaps: CombatCaps;
  /** The choices of todo 118, held whole as the file has them. See `CombatChoices`. */
  combatChoices: CombatChoices;
  /** Health — resting and meditating. Percentages on screen, fractions on disk. */
  restBelow: string;
  restTo: string;
  restBeforeTraps: string;
  /** Rest next door to a lair rather than in it. */
  restNextDoor: boolean;
  /** A lair refilling within this many minutes is rested next door to, as text. */
  restNextDoorMinutes: string;
  restBelowMana: string;
  restToMana: string;
  /** Rest for mana with `med`, and meditate before resting. */
  useMeditate: boolean;
  meditateFirst: boolean;
  /** The spell cast before a rest. */
  restSpell: string;
  /** And where a running loop holds still and walks on again. */
  /** The player's own *use this when that* rules. See `PotionList`. */
  potionRules: PotionRule[];
  /** The realm's own half of those rules — `automation.health.useWards`. */
  useWards: boolean;
  /** Spells — the one cast a rule cannot time. */
  spellAttack: string;
  spellAreaAttack: string;
  spellAreaPrecast: string;
  /** Derive the round spell and the cures from the book. */
  spellAutoChoose: boolean;
  /** Auto Choose's weights, as typed: shares as percents. See `SpellWeights`. */
  spellKillConfidence: string;
  spellHealUrgency: string;
  spellArmourMinMana: string;
  spellBlessMinGain: string;
  spellBlessHealReserve: string;
  spellBlessSwapCommands: string;
  /** Derive the heal, single or party-wide, from the book. */
  spellAutoChooseHeal: boolean;
  spellAreaMinMobs: string;
  spellAreaMinMana: string;
  /** The fallback once the round spell has no effect, and the per-target cast caps (0 is no limit). */
  spellAttackFallback: string;
  spellAttackCasts: string;
  /** The round spell's chain: each spell's mana floor, the fallback's cap, and the third spell. */
  spellAttackMinMana: string;
  spellFallbackCasts: string;
  spellFallbackMinMana: string;
  spellAttackThird: string;
  spellThirdCasts: string;
  spellThirdMinMana: string;
  spellAreaCasts: string;
  /** The drains cast instead while health is low, and the pair that starts and stops them (841). */
  spellDrain: string;
  spellAreaDrain: string;
  spellDrainBelow: string;
  spellDrainTo: string;
  /**
   * The heal, per character: a spell cast on this character, a spell cast on a
   * member, and the pair of figures that start and stop the casting.
   *
   * Two spells because the realm marks which may be cast on whom, and per
   * character because a healer and a warrior on the same machine want
   * different answers — which the Global-only version of this could not give.
   */
  spellHeal: string;
  spellHealPartyWith: string;
  spellHealBelow: string;
  spellHealBelowInCombat: string;
  spellHealTo: string;
  spellHealParty: boolean;
  spellMinMana: string;
  /** The heal's own mana floor, apart from the attack spell's. */
  spellHealMinMana: string;
  /** The heal's mana floor in a fight; 0 uses the one above. */
  spellHealMinManaInCombat: string;
  /** Cures by affliction, and the blessings kept up by events. */
  spellCures: CuresDraft;
  /** What Goes First, and the emergency heal's two lines. */
  spellCastOrder: CastRow[];
  spellEmergencyRounds: string;
  spellEmergencyBelow: string;
  spellBlessings: BlessingDraft[];
  spellNotifyWearOff: boolean;
  spellAutoBless: boolean;
  spellAutoChooseBlessings: boolean;
  spellArmourSpells: boolean;
  spellInvokeItems: boolean;
  /** The items it may use, by name. */
  spellInvokeWith: string[];
  /** Movement — what a route may do on the way. */
  openDoors: boolean;
  openTries: string;
  pickLocks: boolean;
  pickTries: string;
  bashDoors: boolean;
  bashTries: string;
  sneak: boolean;
  runBetweenRounds: boolean;
  provideLight: boolean;
  /** Go back for the kit after a death. */
  recoverGear: boolean;
  recoverGearTries: string;
  recoverGearFloor: string;
  /** The gear back on after `recover corpse`. */
  reequipOnRecover: boolean;
  gearLockHours: string;
  takeDeathPile: boolean;
  lightDimRooms: boolean;
  extinguishInLight: boolean;
  buyLight: boolean;
  /** Conditions as waits, inverted: off waits blindness / poison / confusion out. */
  walkWhileBlind: boolean;
  walkWhilePoisoned: boolean;
  walkWhileConfused: boolean;
  /** Bend down for a key an exit of this room needs. */
  collectKeys: boolean;
  /** The walk's own figures and the three barrier switches (todo 118), held whole as the file has them. */
  moveChoices: MovementChoices;
  /** Going hunting on its own — `automation.hunting`. */
  huntAuto: boolean;
  /** How far to look for a lair, as text; '' is everywhere the exits reach. */
  huntRadius: string;
  /** Copper an hour the hunt should earn, as text; '' is exp alone. */
  huntCash: string;
  /** The hunt's own figures (todo 118), held whole as the carry blocks are. */
  huntChoices: HuntChoices;
  /** Spending character points on the stat screen — `automation.train`. */
  trainStats: boolean;
  /** How the points are spent: by the exp rate, or toward `trainWanted`. */
  trainPick: TrainPick;
  trainLevels: boolean;
  /** The chosen trainer's shop row, as text, or '' for the cheapest. */
  trainTrainer: string;
  /** `automation.train.upTo`, as text, or '' for no ceiling. */
  trainUpTo: string;
  trainWanted: Record<TrainedAttribute, string>;
  /** `automation.train.statHorizon`, as typed. */
  trainStatHorizon: string;
  /** Running a quest's plan — `automation.quests`. */
  questsEnabled: boolean;
  /** `automation.quests.rollTries`, as typed. */
  questsRollTries: string;
  /** Which kit to be in, and when — `automation.gear`. */
  gearEnabled: boolean;
  /** The armour the room calls for, `automation.gear.resists`. */
  gearResists: boolean;
  /** `automation.gear.resistMinSaved`, as typed. */
  gearResistMinSaved: string;
  /** `automation.gear.offersPerSlot`, as typed. */
  gearOffersPerSlot: string;
  gearSets: GearSet[];
  gearOffRoundItem: string;
  /** As text, so a half-typed figure is not read as 0. */
  gearOffRoundEvery: string;
  /*
   * Held whole, like `rewrites`, rather than flattened into eighteen fields.
   * They are the *same four blocks the Global page edits*, and the controls
   * below are that page's controls unchanged — a flattened copy here would be
   * a second spelling of each field for a form to forget one of. The numbers
   * inside are numbers rather than the strings the flat fields use, which is
   * what Global already does with them: a half-typed price reads as the value
   * so far, and the clamp is the same one on both pages.
   */
  loot: LootConfig;
  drop: DropConfig;
  outgrown: OutgrownConfig;
  search: SearchConfig;
  banking: BankingConfig;
  supplies: SuppliesConfig;
  /**
   * The loops this character walks — `automation.loops`.
   *
   * Held whole rather than as a list of names, because a loop *is* its stops:
   * a name with nothing behind it would have to be looked back up in the
   * catalogue at save time, and a character may perfectly well walk a loop
   * that was never in it — one written by hand in its own file.
   */
  loops: Loop[];
  /**
   * Alerts — what this character is worth interrupting you for.
   *
   * One list and two switches. The severity floor, the per-channel mute list
   * and the find watch went with the old surface (todo 02): every question they
   * answered is a row, and two vocabularies for one question is how somebody
   * comes to believe one of them is broken. See `AlertList`.
   */
  alertRules: AlertRule[];
  /** `automation.afk` — answering for an absent player. */
  afkEnabled: boolean;
  afkAfterMinutes: string;
  afkReply: string;
  /** Whether this character answers another player's `@` commands. */
  answerRemotes: boolean;
  lookAtPlayers: boolean;
  /** Its own `automation.aliases`, as written; Global's are added to them. */
  aliases: StatedPair[];
  /** Its own `keys:`, as written; Global's are added to them (todo 134). */
  keys: StatedPair[];
  /** What it inherits as it loads, read only, for a loop through Global's macros. */
  macroBase: ProfileEditable['macroBase'];
  /** Whether the client sets the prompt's shape on the way in — `automation.statline`. */
  statlineControl: boolean;
  /** What the client asks the realm on its own (`automation.asks`). */
  asks: AsksConfig;
  /** The status line and listings this player designed — `ui.rewrites`. */
  rewrites: RewritesUiConfig;
  /** Whether the gang's own channel is one of the channels it answers on. */
  remoteGangpath: boolean;
  /** Whether an invitation from a leader allowed `@join` is joined at once. */
  remoteAutoJoin: boolean;
  /** What anybody in this character's gang may ask for. */
  remoteGang: RemoteName[];
  /** Remotes anybody who has joined this character's party may ask for. */
  remoteParty: RemoteName[];
  /**
   * What each named player may and may not ask for, keyed lower-case.
   *
   * In the form even though the Player flyout is the surface most people use:
   * a profile save writes the whole `automation.remotes` block, so a form that
   * did not carry this would delete every per-player permission the moment
   * somebody pressed Save on an unrelated field.
   */
  remotePlayers: Record<string, RemoteGrant>;
  /** `automation.remotes.maxGets`, as typed. */
  remoteMaxGets: string;
  /** `@relog` and `@panic!` let through to a grant. */
  remoteRelogAndPanic: boolean;
}

/** What Goes First as the form holds it, its share a percent. */
function castOrderForm(
  spells: CastOrderSettings
): Pick<CharacterFields, 'spellCastOrder' | 'spellEmergencyRounds' | 'spellEmergencyBelow'> {
  return {
    spellCastOrder: [...spells.castOrder],
    spellEmergencyRounds: String(spells.emergencyRounds),
    spellEmergencyBelow: percent(spells.emergencyBelow)
  };
}

/** The form's order, in the shape `CastOrderFieldset` draws. */
export function castOrderValuesOf(form: CharacterFields): CastOrderFieldsetProps['values'] {
  return {
    castOrder: form.spellCastOrder,
    emergencyRounds: form.spellEmergencyRounds,
    emergencyBelow: form.spellEmergencyBelow,
    healBelow: form.spellHealBelow,
    healTo: form.spellHealTo
  };
}

/** A change to the order as a change to this form. */
export function castOrderPatch(change: Partial<CastOrderValues>): Partial<CharacterFields> {
  const { castOrder, emergencyRounds, emergencyBelow } = change;
  return {
    ...(castOrder === undefined ? {} : { spellCastOrder: [...castOrder] }),
    ...(emergencyRounds === undefined ? {} : { spellEmergencyRounds: emergencyRounds }),
    ...(emergencyBelow === undefined ? {} : { spellEmergencyBelow: String(emergencyBelow) })
  };
}

/** Where each of `HealFields`' values lives on this form. */
export const HEAL_KEYS = {
  heal: 'spellHeal',
  healPartyWith: 'spellHealPartyWith',
  healBelow: 'spellHealBelow',
  healBelowInCombat: 'spellHealBelowInCombat',
  healTo: 'spellHealTo',
  healMinMana: 'spellHealMinMana',
  healMinManaInCombat: 'spellHealMinManaInCombat',
  autoChooseHeal: 'spellAutoChooseHeal',
  healParty: 'spellHealParty',
  healUrgency: 'spellHealUrgency'
} as const satisfies Record<HealField | HealSwitch, keyof CharacterFields>;

/** The form's heal, in the shape `HealFields` draws. */
export function healValuesOf(form: CharacterFields): HealFieldsProps['values'] {
  return valuesOf(HEAL_KEYS, form) as HealFieldsProps['values'];
}

/** Where each of `AttackFields`' values lives on this form. */
export const ATTACK_KEYS = {
  autoChoose: 'spellAutoChoose',
  attack: 'spellAttack',
  attackFallback: 'spellAttackFallback',
  attackCasts: 'spellAttackCasts',
  attackMinMana: 'spellAttackMinMana',
  fallbackCasts: 'spellFallbackCasts',
  fallbackMinMana: 'spellFallbackMinMana',
  attackThird: 'spellAttackThird',
  thirdCasts: 'spellThirdCasts',
  thirdMinMana: 'spellThirdMinMana',
  minMana: 'spellMinMana',
  areaAttack: 'spellAreaAttack',
  areaMinMobs: 'spellAreaMinMobs',
  areaMinMana: 'spellAreaMinMana',
  areaPrecast: 'spellAreaPrecast',
  areaCasts: 'spellAreaCasts',
  killConfidence: 'spellKillConfidence'
} as const satisfies Record<AttackField | 'autoChoose', keyof CharacterFields>;

/** The form's attack spell, in the shape `AttackFields` draws. */
export function attackValuesOf(form: CharacterFields): AttackFieldsProps['values'] {
  return valuesOf(ATTACK_KEYS, form) as AttackFieldsProps['values'];
}

/** Where each of `DrainFields`' values lives on this form. */
export const DRAIN_KEYS = {
  drain: 'spellDrain',
  areaDrain: 'spellAreaDrain',
  drainBelow: 'spellDrainBelow',
  drainTo: 'spellDrainTo'
} as const satisfies Record<DrainField, keyof CharacterFields>;

/** The form's drain, in the shape `DrainFields` draws. */
export function drainValuesOf(form: CharacterFields): DrainFieldsProps['values'] {
  return valuesOf(DRAIN_KEYS, form) as DrainFieldsProps['values'];
}

/** Where each of `BlessingFields`' switches lives on this form. */
export const BLESSING_KEYS = {
  autoBless: 'spellAutoBless',
  autoChooseBlessings: 'spellAutoChooseBlessings',
  armourSpells: 'spellArmourSpells',
  notifyPartyOnWearOff: 'spellNotifyWearOff',
  armourMinMana: 'spellArmourMinMana',
  blessMinGain: 'spellBlessMinGain',
  blessHealReserve: 'spellBlessHealReserve',
  blessSwapCommandsPerHour: 'spellBlessSwapCommands'
} as const satisfies Record<BlessingSwitch | BlessingWeight, keyof CharacterFields>;

/** The form's blessings, in the shape `BlessingFields` draws. */
export function blessingValuesOf(form: CharacterFields): BlessingFieldsProps['values'] {
  return {
    ...(valuesOf(BLESSING_KEYS, form) as Record<BlessingSwitch, boolean> &
      Record<BlessingWeight, string>),
    blessings: form.spellBlessings
  };
}

/** The settings todo 118 made of fixed figures, as this form types them (shares as percents). */
type ChoiceFields = Pick<
  CharacterFields,
  | 'spellKillConfidence'
  | 'spellHealUrgency'
  | 'spellArmourMinMana'
  | 'spellBlessMinGain'
  | 'spellBlessHealReserve'
  | 'spellBlessSwapCommands'
  | 'hangUpAfterRun'
  | 'gearResistMinSaved'
>;

/** The choices off a resolved or default config, for `formOf` and `emptyForm` alike. */
function choiceFieldsOf(
  spells: SpellWeights,
  hangUp: Pick<HangUpConfig, 'afterRunSeconds'>,
  gear: Pick<GearConfig, 'resistMinSaved'>
): ChoiceFields {
  return {
    spellKillConfidence: percent(spells.killConfidence),
    spellHealUrgency: String(spells.healUrgency),
    spellArmourMinMana: percent(spells.armourMinMana),
    spellBlessMinGain: percent(spells.blessMinGain),
    spellBlessHealReserve: String(spells.blessHealReserve),
    spellBlessSwapCommands: String(spells.blessSwapCommandsPerHour),
    hangUpAfterRun: String(hangUp.afterRunSeconds),
    gearResistMinSaved: String(gear.resistMinSaved)
  };
}

/** A shared field set's values, read off the form: complete, since each key table satisfies a record over its fields. */
function valuesOf(
  keys: Readonly<Record<string, keyof CharacterFields>>,
  form: CharacterFields
): Record<string, CharacterFields[keyof CharacterFields]> {
  return Object.fromEntries(Object.entries(keys).map(([field, key]) => [field, form[key]]));
}

export function formOf(entry: ProfileEditable): CharacterFields {
  return {
    id: entry.id,
    name: entry.name,
    accent: entry.accent,
    theme: entry.theme,
    autoConnect: entry.autoConnect,
    autoReconnect: entry.autoReconnect,
    autoLogin: entry.autoLogin,
    learnLogin: entry.learnLogin,
    lowLives: String(entry.lowLives),
    reconnectTries: String(entry.reconnectTries),
    ...choiceFieldsOf(entry.spells, entry.hangUp, entry.gear),
    serverName: entry.serverName,
    host: entry.target.host,
    port: String(entry.target.port),
    encoding: entry.target.encoding,
    username: entry.username,
    // Never populated from disk: a password that has crossed to a renderer can
    // reach a devtools snapshot, a crash report or a screenshot. Blank means
    // "leave it alone", and `changePassword` is what says otherwise.
    password: '',
    changePassword: false,
    ssh: untouchedSsh(entry.ssh.login, entry.ssh.username),
    login: entry.login,
    locate: entry.locate,
    megamud: null,
    retreat: entry.retreat.enabled,
    retreatBelow: String(Math.round(entry.retreat.belowHealth * 100)),
    retreatBelowMana: String(Math.round(entry.retreat.belowMana * 100)),
    retreatOutnumbered: String(entry.retreat.whenOutnumbered),
    retreatStrategy: entry.retreat.strategy,
    retreatHaven: entry.retreat.safeHavenRoom,
    fleeGoto: entry.fleeGoto.enabled,
    fleeGotoBelow: percent(entry.fleeGoto.belowHealth),
    fleeGotoCommand: entry.fleeGoto.command,
    fleeGotoResume: entry.fleeGoto.resume,
    fleeGotoInParty: entry.fleeGoto.inParty,
    leaveHarm: entry.leaveHarm.enabled,
    hangUp: entry.hangUp.enabled,
    // As a percentage, because that is how somebody thinks about health. The
    // file keeps a fraction, so the whole client holds one representation.
    hangUpBelow: String(Math.round(entry.hangUp.belowHealth * 100)),
    hangUpPenalties: entry.hangUp.penalties,
    hangUpOnPlayer: entry.hangUp.onPlayerInRoom,
    hangUpNaked: entry.hangUp.whenNaked,
    hangUpNakedMargin: percent(entry.hangUp.nakedMargin),
    pvpNotifyGang: entry.pvp.notifyGang,
    pvpAction: entry.pvp.action,
    ...combatAttackFormOf(entry.combat),
    party: partyFormOf(entry.party),
    combatMobRules: entry.combat.mobRules.map((row) => ({ ...row })),
    combatCaps: combatCaps({ ...entry.combat }),
    combatChoices: combatChoices({ ...entry.combat }),
    restBelow: percent(entry.health.restBelow),
    restTo: percent(entry.health.restTo),
    restBeforeTraps: percent(entry.health.restBeforeTraps),
    restBelowMana: percent(entry.health.restBelowMana),
    restToMana: percent(entry.health.restToMana),
    useMeditate: entry.health.useMeditate,
    meditateFirst: entry.health.meditateFirst,
    restSpell: entry.health.restSpell,
    restNextDoor: entry.health.restNextDoor,
    restNextDoorMinutes: String(entry.health.restNextDoorMinutes),
    potionRules: entry.health.potions.map((rule) => ({ ...rule })),
    useWards: entry.health.useWards,
    spellAttack: entry.spells.attack,
    spellAutoChoose: entry.spells.autoChoose,
    spellAreaAttack: entry.spells.areaAttack,
    spellAreaMinMobs: String(entry.spells.areaMinMobs),
    spellAreaMinMana: percent(entry.spells.areaMinMana),
    spellAreaPrecast: entry.spells.areaPrecast,
    spellAttackFallback: entry.spells.attackFallback,
    spellAttackCasts: String(entry.spells.attackCasts),
    spellAttackMinMana: percent(entry.spells.attackMinMana),
    spellFallbackCasts: String(entry.spells.fallbackCasts),
    spellFallbackMinMana: percent(entry.spells.fallbackMinMana),
    spellAttackThird: entry.spells.attackThird,
    spellThirdCasts: String(entry.spells.thirdCasts),
    spellThirdMinMana: percent(entry.spells.thirdMinMana),
    spellAreaCasts: String(entry.spells.areaCasts),
    spellDrain: entry.spells.drain,
    spellAreaDrain: entry.spells.areaDrain,
    spellDrainBelow: percent(entry.spells.drainBelow),
    spellDrainTo: percent(entry.spells.drainTo),
    spellHeal: entry.spells.heal,
    spellHealPartyWith: entry.spells.healPartyWith,
    spellHealBelow: percent(entry.spells.healBelow),
    spellHealBelowInCombat: percent(entry.spells.healBelowInCombat),
    spellHealTo: percent(entry.spells.healTo),
    spellHealParty: entry.spells.healParty,
    spellAutoChooseHeal: entry.spells.autoChooseHeal,
    spellMinMana: percent(entry.spells.minMana),
    spellHealMinMana: percent(entry.spells.healMinMana),
    spellHealMinManaInCombat: percent(entry.spells.healMinManaInCombat),
    spellCures: { ...entry.spells.cures },
    ...castOrderForm(entry.spells),
    spellBlessings: entry.spells.blessings.map((blessing) => ({ ...blessing })),
    spellNotifyWearOff: entry.spells.notifyPartyOnWearOff,
    spellAutoBless: entry.spells.autoBless,
    spellAutoChooseBlessings: entry.spells.autoChooseBlessings,
    spellArmourSpells: entry.spells.armourSpells,
    spellInvokeItems: entry.spells.invokeItems,
    spellInvokeWith: [...entry.spells.invokeWith],
    openDoors: entry.movement.openDoors,
    openTries: String(entry.movement.openTries),
    pickLocks: entry.movement.pickLocks,
    pickTries: String(entry.movement.pickTries),
    bashDoors: entry.movement.bashDoors,
    bashTries: String(entry.movement.bashTries),
    sneak: entry.movement.sneak,
    runBetweenRounds: entry.movement.runBetweenRounds,
    provideLight: entry.movement.provideLight,
    recoverGear: entry.movement.recoverGear,
    recoverGearTries: String(entry.movement.recoverGearTries),
    recoverGearFloor: String(entry.movement.recoverGearFloor),
    reequipOnRecover: entry.movement.reequipOnRecover,
    gearLockHours: String(entry.movement.gearLockHours),
    takeDeathPile: entry.movement.takeDeathPile,
    lightDimRooms: entry.movement.lightDimRooms,
    extinguishInLight: entry.movement.extinguishInLight,
    buyLight: entry.movement.buyLight,
    walkWhileBlind: entry.movement.walkWhileBlind,
    walkWhilePoisoned: entry.movement.walkWhilePoisoned,
    walkWhileConfused: entry.movement.walkWhileConfused,
    collectKeys: entry.movement.collectKeys,
    moveChoices: movementChoices({ ...entry.movement }),
    huntAuto: entry.hunting.enabled,
    huntRadius: entry.hunting.radius > 0 ? String(entry.hunting.radius) : '',
    huntCash: entry.hunting.cashPerHour > 0 ? String(entry.hunting.cashPerHour) : '',
    huntChoices: huntChoices({ ...entry.hunting }),
    trainStats: entry.train.stats,
    trainPick: entry.train.pick,
    trainLevels: entry.train.levels,
    trainTrainer: entry.train.trainer > 0 ? String(entry.train.trainer) : '',
    trainUpTo: entry.train.upTo > 0 ? String(entry.train.upTo) : '',
    trainWanted: wantedStrings(entry.train.wanted),
    trainStatHorizon: String(entry.train.statHorizon),
    questsEnabled: entry.quests.enabled,
    questsRollTries: String(entry.quests.rollTries),
    gearEnabled: entry.gear.enabled,
    gearResists: entry.gear.resists,
    gearOffersPerSlot: String(entry.gear.offersPerSlot),
    gearSets: entry.gear.sets.map((set) => ({ ...set, wear: [...set.wear] })),
    gearOffRoundItem: entry.gear.offRound.item,
    gearOffRoundEvery:
      entry.gear.offRound.everyRounds > 0 ? String(entry.gear.offRound.everyRounds) : '',
    loot: structuredClone(entry.loot),
    drop: structuredClone(entry.drop),
    outgrown: { ...entry.outgrown },
    search: { ...entry.search },
    banking: { ...entry.banking },
    supplies: structuredClone(entry.supplies),
    // This character's *own* loops. What it inherits is shown beside them and
    // is not editable from here -- see `LoopSection`.
    loops: entry.loops,
    alertRules: entry.alerts.rules.map((rule) => ({ ...rule })),
    afkEnabled: entry.afk.enabled,
    afkAfterMinutes: String(entry.afk.afterMinutes),
    afkReply: entry.afk.reply,
    answerRemotes: entry.remotes.enabled,
    remoteGangpath: entry.remotes.gangpath,
    remoteAutoJoin: entry.remotes.autoJoin,
    remoteGang: [...entry.remotes.gang],
    remoteParty: [...entry.remotes.party],
    remotePlayers: entry.remotes.players,
    remoteMaxGets: String(entry.remotes.maxGets),
    remoteRelogAndPanic: entry.remotes.allowRelogAndPanic,
    lookAtPlayers: entry.talk.lookAtPlayers,
    aliases: entry.aliases.map((pair) => ({ ...pair })),
    keys: entry.keys.map((pair) => ({ ...pair })),
    macroBase: entry.macroBase,
    statlineControl: entry.statline.control,
    asks: { ...entry.asks },
    rewrites: entry.rewrites
  };
}

/**
 * Whether two forms say the same thing.
 *
 * Serialised rather than compared field by field, and that is not laziness:
 * this shape is forty fields of strings, booleans and lists that grows every
 * time the screen learns a setting, and a hand-written comparison would go
 * stale silently — the symptom being an undo step that does nothing, or a save
 * that never fires for one field. The values are all JSON-shaped by
 * construction, because they came out of form controls.
 */
export function sameForm(a: CharacterFields, b: CharacterFields): boolean {
  return sameJson(a, b);
}

/**
 * The form as the file wants it.
 *
 * Lifted out of the submit handler because there are two callers now: the
 * button that creates a character, and the save that happens on its own while
 * one is edited. Two copies of this translation would be two places for a field
 * to be forgotten, and the symptom of forgetting one is a setting that saves
 * from one route and not the other.
 */
export function draftOf(form: CharacterFields): ProfileDraft {
  return {
    name: form.name,
    server:
      form.serverName !== null
        ? { kind: 'saved', name: form.serverName }
        : {
            kind: 'inline',
            host: form.host,
            port: Number.parseInt(form.port, 10),
            encoding: form.encoding
          },
    username: form.username,
    password: form.password,
    changePassword: form.changePassword,
    ssh: form.ssh,
    autoConnect: form.autoConnect,
    autoReconnect: form.autoReconnect,
    autoLogin: form.autoLogin,
    learnLogin: form.learnLogin,
    // A field cleared to retype is the default, never 0: 0 turns the question off.
    lowLives: asLowLives(form.lowLives),
    reconnectTries: asReconnectTries(form.reconnectTries),
    accent: form.accent,
    theme: form.theme,
    login: form.login,
    locate: form.locate,
    retreat: {
      enabled: form.retreat,
      belowHealth: (Number.parseInt(form.retreatBelow, 10) || 0) / 100,
      belowMana: (Number.parseInt(form.retreatBelowMana, 10) || 0) / 100,
      whenOutnumbered: Number.parseInt(form.retreatOutnumbered, 10) || 0,
      strategy: asRetreatStrategy(form.retreatStrategy),
      safeHavenRoom: form.retreatHaven.trim()
    },
    fleeGoto: {
      enabled: form.fleeGoto,
      belowHealth: fractionOf(form.fleeGotoBelow),
      command: form.fleeGotoCommand.trim(),
      resume: form.fleeGotoResume,
      inParty: form.fleeGotoInParty
    },
    leaveHarm: { enabled: form.leaveHarm },
    combat: {
      ...combatAttackOf(form),
      mobRules: form.combatMobRules,
      ...form.combatCaps,
      // The fields keep each figure as typed; the draft holds risky under safe.
      ...combatChoices(form.combatChoices)
    },
    hangUp: {
      enabled: form.hangUp,
      belowHealth: (Number.parseInt(form.hangUpBelow, 10) || 0) / 100,
      penalties: form.hangUpPenalties,
      onPlayerInRoom: form.hangUpOnPlayer,
      whenNaked: form.hangUpNaked,
      nakedMargin: fractionOf(form.hangUpNakedMargin),
      afterRunSeconds: int(
        form.hangUpAfterRun,
        DEFAULT_SAFETY.hangUp.afterRunSeconds,
        ...HANG_UP_RANGES.afterRunSeconds
      )
    },
    pvp: { notifyGang: form.pvpNotifyGang, action: form.pvpAction },
    party: partyOf(form.party),
    health: {
      restBelow: fractionOf(form.restBelow),
      restTo: fractionOf(form.restTo),
      restBeforeTraps: fractionOf(form.restBeforeTraps),
      restBelowMana: fractionOf(form.restBelowMana),
      restToMana: fractionOf(form.restToMana),
      useMeditate: form.useMeditate,
      meditateFirst: form.meditateFirst,
      restSpell: form.restSpell.trim(),
      restNextDoor: form.restNextDoor,
      restNextDoorMinutes: restNextDoorMinutesOf(form.restNextDoorMinutes),
      // Kept whole, and a nameless row is dropped by `normalizePotionRules` the
      // way a nameless blessing is: a rule naming nothing fires on nothing.
      potions: form.potionRules.map((rule) => ({ ...rule, name: rule.name.trim() })),
      useWards: form.useWards
    },
    spells: {
      attack: form.spellAttack.trim(),
      autoChoose: form.spellAutoChoose,
      areaAttack: form.spellAreaAttack.trim(),
      areaMinMobs: Math.max(1, Number.parseInt(form.spellAreaMinMobs, 10) || 3),
      areaMinMana: fractionOf(form.spellAreaMinMana),
      areaPrecast: form.spellAreaPrecast.trim(),
      attackFallback: form.spellAttackFallback.trim(),
      attackCasts: wholeOf(form.spellAttackCasts),
      attackMinMana: fractionOf(form.spellAttackMinMana),
      fallbackCasts: wholeOf(form.spellFallbackCasts),
      fallbackMinMana: fractionOf(form.spellFallbackMinMana),
      attackThird: form.spellAttackThird.trim(),
      thirdCasts: wholeOf(form.spellThirdCasts),
      thirdMinMana: fractionOf(form.spellThirdMinMana),
      areaCasts: wholeOf(form.spellAreaCasts),
      drain: form.spellDrain.trim(),
      areaDrain: form.spellAreaDrain.trim(),
      drainBelow: fractionOf(form.spellDrainBelow),
      drainTo: fractionOf(form.spellDrainTo),
      heal: form.spellHeal.trim(),
      healPartyWith: form.spellHealPartyWith.trim(),
      healBelow: fractionOf(form.spellHealBelow),
      healBelowInCombat: fractionOf(form.spellHealBelowInCombat),
      healTo: fractionOf(form.spellHealTo),
      healParty: form.spellHealParty,
      autoChooseHeal: form.spellAutoChooseHeal,
      minMana: fractionOf(form.spellMinMana),
      healMinMana: fractionOf(form.spellHealMinMana),
      healMinManaInCombat: fractionOf(form.spellHealMinManaInCombat),
      cures: {
        blindness: form.spellCures.blindness.trim(),
        poison: form.spellCures.poison.trim(),
        disease: form.spellCures.disease.trim(),
        freedom: form.spellCures.freedom.trim()
      },
      ...castOrderSettings({
        castOrder: form.spellCastOrder,
        emergencyRounds: form.spellEmergencyRounds,
        emergencyBelow: fractionOf(form.spellEmergencyBelow)
      }),
      blessings: form.spellBlessings.map((blessing) => ({
        ...blessing,
        spell: blessing.spell.trim()
      })),
      notifyPartyOnWearOff: form.spellNotifyWearOff,
      autoBless: form.spellAutoBless,
      autoChooseBlessings: form.spellAutoChooseBlessings,
      armourSpells: form.spellArmourSpells,
      invokeItems: form.spellInvokeItems,
      invokeWith: [...form.spellInvokeWith],
      ...spellWeights({
        killConfidence: shareOf(form.spellKillConfidence),
        healUrgency: form.spellHealUrgency,
        armourMinMana: shareOf(form.spellArmourMinMana),
        blessMinGain: shareOf(form.spellBlessMinGain),
        blessHealReserve: form.spellBlessHealReserve,
        blessSwapCommandsPerHour: form.spellBlessSwapCommands
      })
    },
    movement: {
      openDoors: form.openDoors,
      openTries: Number.parseInt(form.openTries, 10) || 0,
      pickLocks: form.pickLocks,
      pickTries: Number.parseInt(form.pickTries, 10) || 0,
      bashDoors: form.bashDoors,
      bashTries: Number.parseInt(form.bashTries, 10) || 0,
      sneak: form.sneak,
      runBetweenRounds: form.runBetweenRounds,
      provideLight: form.provideLight,
      recoverGear: form.recoverGear,
      recoverGearTries: Number.parseInt(form.recoverGearTries, 10) || 0,
      recoverGearFloor: Number.parseInt(form.recoverGearFloor, 10) || 0,
      reequipOnRecover: form.reequipOnRecover,
      gearLockHours: Number.parseInt(form.gearLockHours, 10) || 0,
      takeDeathPile: form.takeDeathPile,
      lightDimRooms: form.lightDimRooms,
      extinguishInLight: form.extinguishInLight,
      buyLight: form.buyLight,
      walkWhileBlind: form.walkWhileBlind,
      walkWhilePoisoned: form.walkWhilePoisoned,
      walkWhileConfused: form.walkWhileConfused,
      collectKeys: form.collectKeys,
      ...form.moveChoices
    },
    hunting: {
      enabled: form.huntAuto,
      // Blank and 0 are the same answer — *everywhere the exits reach* — which
      // is what the field's own hint says.
      radius: Number.parseInt(form.huntRadius, 10) || 0,
      cashPerHour: Math.max(0, Number.parseInt(form.huntCash, 10) || 0),
      ...form.huntChoices
    },
    train: {
      stats: form.trainStats,
      pick: form.trainPick,
      wanted: wantedNumbers(form.trainWanted),
      levels: form.trainLevels,
      // 0 is *the cheapest that will take me*, which is what the picker's
      // first entry means and what an unset field says.
      trainer: Number.parseInt(form.trainTrainer, 10) || 0,
      upTo: Math.max(0, Number.parseInt(form.trainUpTo, 10) || 0),
      statHorizon: int(
        form.trainStatHorizon,
        DEFAULT_CONFIG.automation.train.statHorizon,
        ...TRAIN_RANGES.statHorizon
      )
    },
    quests: {
      enabled: form.questsEnabled,
      rollTries: int(
        form.questsRollTries,
        DEFAULT_CONFIG.automation.quests.rollTries,
        ...QUESTS_RANGES.rollTries
      )
    },
    gear: {
      enabled: form.gearEnabled,
      // Rows are kept as typed and dropped at the boundary, so a set being
      // written does not vanish from under the caret on the next save.
      sets: form.gearSets.map((set) => ({
        ...set,
        name: set.name.trim(),
        mob: set.mob.trim(),
        wear: set.wear.map((item) => item.trim()).filter((item) => item.length > 0)
      })),
      offRound: {
        item: form.gearOffRoundItem.trim(),
        everyRounds: Number.parseInt(form.gearOffRoundEvery, 10) || 0
      },
      resists: form.gearResists,
      resistMinSaved: int(
        form.gearResistMinSaved,
        DEFAULT_CONFIG.automation.gear.resistMinSaved,
        ...GEAR_RANGES.resistMinSaved
      ),
      offersPerSlot: int(
        form.gearOffersPerSlot,
        DEFAULT_CONFIG.automation.gear.offersPerSlot,
        ...GEAR_RANGES.offersPerSlot
      )
    },
    loot: form.loot,
    drop: form.drop,
    outgrown: form.outgrown,
    search: form.search,
    banking: form.banking,
    supplies: form.supplies,
    loops: form.loops,
    alerts: {
      // Whole, with the name trimmed as `normalizeAlertRules` trims it: a row
      // naming nothing is inert rather than firing on everything.
      rules: form.alertRules.map((rule) => ({ ...rule, name: rule.name.trim() }))
    },
    afk: {
      enabled: form.afkEnabled,
      afterMinutes: Math.max(1, Number.parseInt(form.afkAfterMinutes, 10) || 5),
      reply: form.afkReply.trim()
    },
    remotes: {
      enabled: form.answerRemotes,
      gangpath: form.remoteGangpath,
      autoJoin: form.remoteAutoJoin,
      gang: form.remoteGang,
      party: form.remoteParty,
      players: form.remotePlayers,
      maxGets: int(
        form.remoteMaxGets,
        DEFAULT_CONFIG.automation.remotes.maxGets,
        ...REMOTES_RANGES.maxGets
      ),
      allowRelogAndPanic: form.remoteRelogAndPanic
    },
    talk: { lookAtPlayers: form.lookAtPlayers },
    statline: { control: form.statlineControl },
    asks: form.asks,
    aliases: form.aliases,
    keys: form.keys,
    rewrites: form.rewrites
  };
}

/**
 * A new character that starts where an existing one does.
 *
 * Making the second character on a realm otherwise means retyping a server, a
 * login script, four combat verbs and every threshold — all of which the first
 * one already states, and all of which somebody typed once and can get subtly
 * wrong the second time.
 *
 * Three things it does **not** carry, and each is the point rather than a
 * limitation:
 *
 * - **The identity.** The file name and the display name are what make it a
 *   different character; two characters under one name is not what anybody
 *   means by "copy", and the id names the session, the log and the tab.
 * - **The password.** It cannot: the screen was never told it. The username is
 *   carried because a second character is usually on the same account, and
 *   the form says the password still has to be typed — there is no shared
 *   account to name instead, so it has to be retyped by hand.
 * - **Anything afterwards.** This is a starting point, not a link. A change to
 *   the character it was copied from does not follow, which is the same thing
 *   `overlay` means everywhere else: what a file states, it states.
 */
export function copyOf(entry: ProfileEditable): CharacterFields {
  return {
    ...formOf(entry),
    id: '',
    name: '',
    /*
     * Never on by default, whatever the source said. A character that dialled
     * on the next launch because the one it was copied from does is a
     * connection nobody asked for — and on this realm a connection is not free.
     */
    autoConnect: false,
    password: '',
    changePassword: true,
    // Nor the SSH login, whose key and password the copy does not have either.
    ssh: untouchedSsh()
  };
}

/**
 * A fraction on disk, a percentage on screen.
 *
 * One representation in the file, the one people think in on the form — the
 * same split every other threshold here uses, and the reason the file keeps
 * fractions at all: a threshold means the same thing at every level only if it
 * is a fraction of maximum.
 *
 * This form keeps every field as the string in its box, so the percent is one too.
 */
const percent = (fraction: number): string => String(percentOf(fraction));

/**
 * A character that does not exist yet, started from the Global defaults.
 *
 * "Global" is exactly that and nothing else: a set of starting values for the
 * next realm and the next character. A new character takes a **copy** of them
 * here and states them in its own file, so from that moment it owns them —
 * changing a default afterwards is a change to what the *next* character
 * starts with, not a change that reaches back into the ones already made.
 *
 * `DEFAULT_CONFIG` is the fallback rather than the source, for the case where
 * the screen is drawing a form before the snapshot has arrived. The two agree
 * whenever the options file has not been edited, which is what makes falling
 * back to it safe.
 *
 * `loops` is the one field that starts **empty** whatever the defaults say, and
 * the difference is load-bearing: a character's loops are the files in its own
 * `loops/` directory rather than a list, and a character with none walks
 * everything its realm and the global directory lend it. Copying them in would
 * duplicate files rather than settings.
 */
export function emptyForm(
  servers: SettingsSnapshot['servers'],
  defaults: GlobalDraft | null
): CharacterFields {
  const combat = defaults?.automation.combat ?? DEFAULT_COMBAT;
  const health = defaults?.automation.health ?? DEFAULT_HEALTH;
  const party = defaults?.automation.party ?? DEFAULT_CONFIG.automation.party;
  const movement = defaults?.automation.movement ?? DEFAULT_MOVEMENT;
  const hunting = defaults?.automation.hunting ?? DEFAULT_CONFIG.automation.hunting;
  const train = defaults?.automation.train ?? DEFAULT_CONFIG.automation.train;
  const quests = defaults?.automation.quests ?? DEFAULT_CONFIG.automation.quests;
  const gear = defaults?.automation.gear ?? DEFAULT_CONFIG.automation.gear;
  const spells = defaults?.automation.spells ?? DEFAULT_SPELLS;
  const alerts = defaults?.ui.alerts ?? DEFAULT_ALERTS;
  const remotes = defaults?.automation.remotes ?? DEFAULT_CONFIG.automation.remotes;
  const afk = defaults?.automation.afk ?? DEFAULT_CONFIG.automation.afk;
  const talk = defaults?.automation.talk ?? DEFAULT_CONFIG.automation.talk;
  const statline = defaults?.automation.statline ?? DEFAULT_CONFIG.automation.statline;
  const rewrites = defaults?.ui.rewrites ?? DEFAULT_CONFIG.ui.rewrites;
  const retreat = defaults?.automation.retreat ?? DEFAULT_CONFIG.automation.safety.retreat;
  const fleeGoto = defaults?.automation.fleeGoto ?? DEFAULT_CONFIG.automation.safety.fleeGoto;
  const leaveHarm = defaults?.automation.leaveHarm ?? DEFAULT_CONFIG.automation.safety.leaveHarm;
  const hangUp = defaults?.automation.hangUp ?? DEFAULT_CONFIG.automation.safety.hangUp;
  const pvp = defaults?.automation.pvp ?? DEFAULT_CONFIG.automation.safety.pvp;
  const loot = defaults?.automation.loot ?? DEFAULT_CONFIG.automation.loot;
  const drop = defaults?.automation.drop ?? DEFAULT_CONFIG.automation.drop;
  const outgrown = defaults?.automation.outgrown ?? DEFAULT_CONFIG.automation.outgrown;
  const search = defaults?.automation.search ?? DEFAULT_CONFIG.automation.search;
  const banking = defaults?.automation.banking ?? DEFAULT_CONFIG.automation.banking;
  const supplies = defaults?.automation.supplies ?? DEFAULT_CONFIG.automation.supplies;

  return {
    id: '',
    name: '',
    accent: 'cyan',
    theme: '',
    /*
     * Never on, whatever the default says. A character that dialled on the next
     * launch because of a setting somebody made for a different one is a
     * connection nobody asked for, and on this realm a connection is not free.
     */
    autoConnect: false,
    /*
     * On, unlike the line above it. Dialling a character nobody asked to dial
     * is a connection they did not choose; putting back one the network took
     * away is the connection they did — and on this realm a character left
     * standing while its client sits at a closed socket is one being killed.
     */
    autoReconnect: true,
    autoLogin: true,
    learnLogin: true,
    lowLives: String(DEFAULT_LOW_LIVES),
    reconnectTries: String(DEFAULT_RECONNECT_TRIES),
    ...choiceFieldsOf(spells, hangUp, gear),
    /*
     * The realm the client ships as its default, by name — and the first realm
     * on disk only if that one is not there.
     *
     * It used to be `servers[0]` outright, which made the default whichever
     * realm's *directory* sorted first: a choice nobody had stated, that moved
     * when a realm was added, and that could only be changed by renaming a
     * directory. `DEFAULT_REALM_NAME` states it in one place instead, beside
     * the `server:` line in `profile.default.yaml` that says the same thing to
     * anybody writing a character by hand.
     */
    serverName:
      servers.find((entry) => entry.name.toLowerCase() === DEFAULT_REALM_NAME.toLowerCase())
        ?.name ??
      servers[0]?.name ??
      null,
    host: '',
    port: '23',
    encoding: 'cp437',
    username: '',
    password: '',
    changePassword: true,
    ssh: untouchedSsh(),
    login: [],
    // A new character follows its realm, as its empty script does.
    locate: null,
    megamud: null,
    retreat: retreat.enabled,
    retreatBelow: percent(retreat.belowHealth),
    retreatBelowMana: percent(retreat.belowMana),
    retreatOutnumbered: String(retreat.whenOutnumbered),
    retreatStrategy: retreat.strategy,
    retreatHaven: retreat.safeHavenRoom,
    fleeGoto: fleeGoto.enabled,
    fleeGotoBelow: percent(fleeGoto.belowHealth),
    // Not the options file's command copied down: it would outrank the realm's.
    fleeGotoCommand: '',
    fleeGotoResume: fleeGoto.resume,
    fleeGotoInParty: fleeGoto.inParty,
    leaveHarm: leaveHarm.enabled,
    hangUp: hangUp.enabled,
    hangUpBelow: percent(hangUp.belowHealth),
    // Not the options file's answer copied down: a copy would outrank the
    // realm's own, and whether a realm charges is a fact about the realm.
    hangUpPenalties: null,
    hangUpOnPlayer: hangUp.onPlayerInRoom,
    hangUpNaked: hangUp.whenNaked,
    hangUpNakedMargin: percent(hangUp.nakedMargin),
    pvpNotifyGang: pvp.notifyGang,
    pvpAction: pvp.action,
    ...combatAttackFormOf(combat),
    party: partyFormOf(party),
    combatMobRules: combat.mobRules.map((row) => ({ ...row })),
    combatCaps: combatCaps({ ...combat }),
    combatChoices: combatChoices({ ...combat }),
    restBelow: percent(health.restBelow),
    restTo: percent(health.restTo),
    restBeforeTraps: percent(health.restBeforeTraps),
    restBelowMana: percent(health.restBelowMana),
    restToMana: percent(health.restToMana),
    useMeditate: health.useMeditate,
    meditateFirst: health.meditateFirst,
    restSpell: health.restSpell,
    restNextDoor: health.restNextDoor,
    restNextDoorMinutes: String(health.restNextDoorMinutes),
    potionRules: health.potions.map((rule) => ({ ...rule })),
    useWards: health.useWards,
    spellAttack: spells.attack,
    spellAutoChoose: spells.autoChoose,
    spellAreaAttack: spells.areaAttack,
    spellAreaMinMobs: String(spells.areaMinMobs),
    spellAreaMinMana: percent(spells.areaMinMana),
    spellAreaPrecast: spells.areaPrecast,
    spellAttackFallback: spells.attackFallback,
    spellAttackCasts: String(spells.attackCasts),
    spellAttackMinMana: percent(spells.attackMinMana),
    spellFallbackCasts: String(spells.fallbackCasts),
    spellFallbackMinMana: percent(spells.fallbackMinMana),
    spellAttackThird: spells.attackThird,
    spellThirdCasts: String(spells.thirdCasts),
    spellThirdMinMana: percent(spells.thirdMinMana),
    spellAreaCasts: String(spells.areaCasts),
    spellDrain: spells.drain,
    spellAreaDrain: spells.areaDrain,
    spellDrainBelow: percent(spells.drainBelow),
    spellDrainTo: percent(spells.drainTo),
    spellHeal: spells.heal,
    spellHealPartyWith: spells.healPartyWith,
    spellHealBelow: percent(spells.healBelow),
    spellHealBelowInCombat: percent(spells.healBelowInCombat),
    spellHealTo: percent(spells.healTo),
    spellHealParty: spells.healParty,
    spellAutoChooseHeal: spells.autoChooseHeal,
    spellMinMana: percent(spells.minMana),
    spellHealMinMana: percent(spells.healMinMana),
    spellHealMinManaInCombat: percent(spells.healMinManaInCombat),
    spellCures: { ...spells.cures },
    ...castOrderForm(spells),
    spellBlessings: spells.blessings.map((blessing) => ({ ...blessing })),
    spellNotifyWearOff: spells.notifyPartyOnWearOff,
    spellAutoBless: spells.autoBless,
    spellAutoChooseBlessings: spells.autoChooseBlessings,
    spellArmourSpells: spells.armourSpells,
    spellInvokeItems: spells.invokeItems,
    spellInvokeWith: [...spells.invokeWith],
    openDoors: movement.openDoors,
    openTries: String(movement.openTries),
    pickLocks: movement.pickLocks,
    pickTries: String(movement.pickTries),
    bashDoors: movement.bashDoors,
    bashTries: String(movement.bashTries),
    sneak: movement.sneak,
    runBetweenRounds: movement.runBetweenRounds,
    provideLight: movement.provideLight,
    recoverGear: movement.recoverGear,
    recoverGearTries: String(movement.recoverGearTries),
    recoverGearFloor: String(movement.recoverGearFloor),
    reequipOnRecover: movement.reequipOnRecover,
    gearLockHours: String(movement.gearLockHours),
    takeDeathPile: movement.takeDeathPile,
    lightDimRooms: movement.lightDimRooms,
    extinguishInLight: movement.extinguishInLight,
    buyLight: movement.buyLight,
    walkWhileBlind: movement.walkWhileBlind,
    walkWhilePoisoned: movement.walkWhilePoisoned,
    walkWhileConfused: movement.walkWhileConfused,
    collectKeys: movement.collectKeys,
    moveChoices: movementChoices({ ...movement }),
    huntAuto: hunting.enabled,
    huntRadius: hunting.radius > 0 ? String(hunting.radius) : '',
    huntCash: hunting.cashPerHour > 0 ? String(hunting.cashPerHour) : '',
    huntChoices: huntChoices({ ...hunting }),
    trainStats: train.stats,
    trainPick: train.pick,
    trainLevels: train.levels,
    trainTrainer: train.trainer > 0 ? String(train.trainer) : '',
    trainUpTo: train.upTo > 0 ? String(train.upTo) : '',
    trainWanted: wantedStrings(train.wanted),
    trainStatHorizon: String(train.statHorizon),
    questsEnabled: quests.enabled,
    questsRollTries: String(quests.rollTries),
    gearEnabled: gear.enabled,
    gearResists: gear.resists,
    gearOffersPerSlot: String(gear.offersPerSlot),
    gearSets: gear.sets.map((set) => ({ ...set, wear: [...set.wear] })),
    gearOffRoundItem: gear.offRound.item,
    gearOffRoundEvery: gear.offRound.everyRounds > 0 ? String(gear.offRound.everyRounds) : '',
    loot: structuredClone(loot),
    drop: structuredClone(drop),
    outgrown: { ...outgrown },
    search: { ...search },
    banking: { ...banking },
    supplies: structuredClone(supplies),
    loops: [],
    alertRules: (alerts.rules ?? []).map((rule) => ({ ...rule })),
    afkEnabled: afk.enabled,
    afkAfterMinutes: String(afk.afterMinutes),
    afkReply: afk.reply,
    answerRemotes: remotes.enabled,
    remoteGangpath: remotes.gangpath,
    remoteAutoJoin: remotes.autoJoin,
    remoteGang: [...remotes.gang],
    remoteParty: [...remotes.party],
    remotePlayers: remotes.players,
    remoteMaxGets: String(remotes.maxGets),
    remoteRelogAndPanic: remotes.allowRelogAndPanic,
    lookAtPlayers: talk.lookAtPlayers,
    // None of its own: Global's reach it through the overlay.
    aliases: [],
    keys: [],
    macroBase:
      defaults === null
        ? { keys: DEFAULT_CONFIG.keys, aliases: DEFAULT_CONFIG.automation.aliases }
        : {
            keys: normalizeKeys(pairsRecord(defaults.keys)),
            aliases: normalizeAliases(pairsRecord(defaults.automation.aliases))
          },
    statlineControl: statline.control,
    asks: { ...(defaults?.automation.asks ?? DEFAULT_CONFIG.automation.asks) },
    rewrites
  };
}

/** The fields When to Attack and How to Attack draw, each figure as typed (ui_cleanup 14). */
export type CombatAttackForm = Pick<
  CharacterFields,
  | 'combatAttack'
  | 'combatOpener'
  | 'combatHideForOpener'
  | 'combatSmashWeapon'
  | 'combatEngage'
  | 'combatRetaliate'
  | 'combatPoliteAttacks'
  | 'combatMaxMobs'
  | 'combatMinMobs'
  | 'combatRefresh'
>;

/** The `automation.combat` keys those two fieldsets edit. */
type CombatAttack = Pick<
  CombatConfig,
  | 'attack'
  | 'opener'
  | 'hideForOpener'
  | 'smashWeapon'
  | 'engage'
  | 'retaliate'
  | 'politeAttacks'
  | 'maxMobs'
  | 'minMobs'
  | 'refreshRounds'
>;

export function combatAttackFormOf(combat: CombatAttack): CombatAttackForm {
  return {
    combatAttack: combat.attack,
    combatOpener: combat.opener,
    combatHideForOpener: combat.hideForOpener,
    combatSmashWeapon: combat.smashWeapon,
    combatEngage: combat.engage,
    combatRetaliate: combat.retaliate,
    combatPoliteAttacks: combat.politeAttacks,
    combatMaxMobs: String(combat.maxMobs),
    combatMinMobs: String(combat.minMobs),
    combatRefresh: String(combat.refreshRounds)
  };
}

export function combatAttackOf(form: CombatAttackForm): CombatAttack {
  return {
    attack: form.combatAttack,
    opener: form.combatOpener,
    hideForOpener: form.combatHideForOpener,
    smashWeapon: form.combatSmashWeapon,
    engage: form.combatEngage,
    retaliate: form.combatRetaliate,
    politeAttacks: form.combatPoliteAttacks,
    maxMobs: Number.parseInt(form.combatMaxMobs, 10) || 0,
    minMobs: Math.max(0, Number.parseInt(form.combatMinMobs, 10) || 0),
    refreshRounds: Number.parseInt(form.combatRefresh, 10) || 0
  };
}

/**
 * The party settings as a form holds them (todo 831): each switch as it is,
 * each figure as typed, a share of health as a percentage.
 */
export type PartyForm = {
  [K in keyof PartyConfig]: PartyConfig[K] extends boolean
    ? boolean
    : PartyConfig[K] extends PartyRankChoice
      ? PartyRankChoice
      : string;
};

export function partyFormOf(party: PartyConfig): PartyForm {
  return {
    ...party,
    askForHealBelow: percent(party.askForHealBelow),
    waitBelow: percent(party.waitBelow),
    waitMinutes: String(party.waitMinutes),
    sneakWaitMs: String(party.sneakWaitMs),
    parSeconds: String(party.parSeconds),
    parEveryRounds: String(party.parEveryRounds),
    regroupMinutes: String(party.regroupMinutes),
    comebackRooms: String(party.comebackRooms),
    fetchMinutes: String(party.fetchMinutes),
    reinviteMinutes: String(party.reinviteMinutes),
    parAtLoss: percent(party.parAtLoss)
  };
}

export function partyOf(form: PartyForm): PartyConfig {
  return {
    ...form,
    askForHealBelow: fractionOf(form.askForHealBelow),
    waitBelow: fractionOf(form.waitBelow),
    // A field left empty keeps the shipped figure: 0 here means *wait for ever*.
    waitMinutes: wholeOf(form.waitMinutes, DEFAULT_CONFIG.automation.party.waitMinutes),
    sneakWaitMs: wholeOf(form.sneakWaitMs, DEFAULT_CONFIG.automation.party.sneakWaitMs),
    parSeconds: wholeOf(form.parSeconds, DEFAULT_CONFIG.automation.party.parSeconds),
    parEveryRounds: wholeOf(form.parEveryRounds, DEFAULT_CONFIG.automation.party.parEveryRounds),
    regroupMinutes: wholeOf(form.regroupMinutes, DEFAULT_CONFIG.automation.party.regroupMinutes),
    comebackRooms: wholeOf(form.comebackRooms, DEFAULT_CONFIG.automation.party.comebackRooms),
    fetchMinutes: wholeOf(form.fetchMinutes, DEFAULT_CONFIG.automation.party.fetchMinutes),
    reinviteMinutes: wholeOf(form.reinviteMinutes, DEFAULT_CONFIG.automation.party.reinviteMinutes),
    // A cleared field keeps the shipped share: 0 would ask `par` every round at any loss.
    parAtLoss: shareOf(form.parAtLoss) ?? DEFAULT_CONFIG.automation.party.parAtLoss
  };
}
