/**
 * Fighting on the character's behalf.
 *
 * The thing MegaMUD was actually for, and the last part of this client that a
 * person still had to do by hand. It answers two questions and nothing else:
 * **what, if anything, to open a fight with**, and **what to send while one is
 * running**. Everything after that belongs to the arbiter — this proposes
 * intents to `CommandQueue` and never touches a socket, per
 * docs/legacy-assessment.md §6.
 *
 * ## What it will start a fight with
 *
 * A monster the realm data says would have attacked anyway. That is the whole
 * argument for acting unasked: hitting something that was about to hit you
 * costs a first strike it was going to spend on you, while hitting something
 * that would have left you alone starts a fight in a room nobody chose. So
 * `engage: hostile` — the default — means `Monsters.Align` and `Monsters.Type`
 * say so (`shared/mobs.ts`, read out of `Mob.ShouldMobAttackTarget`), not that
 * a name looks monstrous.
 *
 * Three refusals follow from that and are not configurable:
 *
 * - **Never a player.** Not at `engage: all`, by any setting. On a PvP
 *   realm the first blow opens a five-minute window in which a disconnect is
 *   penalised and can kill (docs/greatermud/combat.md), and the thing on the
 *   other end is a person. A rule can say it in as many words; this will not
 *   decide it.
 * - **Never something nothing has placed.** A capitalised name absent from the
 *   roster and from the realm's monster table is `unknown`, and `unknown` is
 *   not `mob`. A named quest NPC and a player who has not been listed yet look
 *   identical from here.
 * - **Never a monster the realm calls good.** `Mob.GetEPCostForAttacking`
 *   charges ten evil points for hitting a `Good` or `LawfulGood` target and
 *   nothing for any other alignment. That cost is not to the fight: it is
 *   cumulative, it moves a Neutral character towards Outlaw, and it changes who
 *   attacks them afterwards. Spending a character's standing is not a decision
 *   this client makes unasked, at any setting.
 *
 * And one that *is* configurable, because it is a genuine trade rather than a
 * refusal: **a name the realm data disagrees with itself about**. Twenty-one of
 * the shipped realm's 1,451 names cover rows with different dispositions, and
 * `giant rat` is one of them — two rows ChaoticEvil, one Good — so this is not
 * a corner case, it is the first monster anybody meets. Refusing every name
 * whose rows are not unanimous would have made the feature not work on the
 * commonest monster in the game, which is why the alignment cost is a
 * three-state (`AlignmentCost`) rather than a flag: *always* is a refusal,
 * *sometimes* is the same coin toss the disposition is uncertain about, and
 * both belong to one setting. `engage: hostile` leaves them; `likely` takes
 * them, knowing the wrong guess costs ten points.
 *
 * ## Ordering, which is settled rather than configured
 *
 * **Running away outranks fighting.** The escape is proposed in the `emergency`
 * band and this in `combat`, and while one is in flight nothing here opens a
 * fight at all: a client that ran from a room and swung on the way out would
 * have spent the escape and stayed in the fight.
 *
 * **The player outranks both**, which costs nothing here — the queue already
 * stands down while somebody is typing.
 *
 * ## Why this is not a rule
 *
 * `automation.rules` is the right home for "rest when hurt" and "cast this when
 * that". It is the wrong home for this, because the question in the middle —
 * *is the thing in front of me going to attack me, and is it a person* — is not
 * one a guard expression can ask. The guard fields it would need (`threats`) are
 * derived from exactly the work this module does.
 */
import {
  AttackSpells,
  type AttackSpellEvents,
  type Proposal,
  type SpellTarget
} from './AttackSpells';
import { taken, type CommandQueue, type Offered } from './CommandQueue';
import { countMobs, fallenTarget, mobCounts } from './RuleEngine';
import { isCastResult } from '../../shared/spellcraft';
import { t } from '../app/i18n';
import type { EngageDecision } from '../../shared/automation';
import type { DecisionKind } from '../../shared/decisionSettings';
import { avoided, fledForgetMs, type FledEntry } from '../../shared/fled';
import { deathNamed, type Block, type BlockType } from '../../shared/blocks';
import { NO_ATTACK_SPELL_LORE, type AttackSpellLore } from '../../shared/lore';
import {
  canBeFought,
  healthLeft,
  standingOf,
  sameVisit,
  withAParty,
  type CharacterState,
  type RoomOccupant
} from '../../shared/character';
import { withPetrified } from '../../shared/personalSpawns';
import { attackAim, castAimedAt, occupantNamed } from '../../shared/aim';
import { PLAIN_ATTACK_VERB } from '../../shared/attackOptions';
import { commandOf, REREAD_ROOM } from '../../shared/commands';
import {
  DEFAULT_CONFIG,
  type CombatConfig,
  type PartyConfig,
  type SpellsConfig
} from '../../shared/config';
import {
  attacksFirst,
  avoidedFor,
  DEFAULT_MOB_PRIORITY,
  hitsBack,
  isBanded,
  leavesAlone,
  mobListed,
  mobRuleFor,
  rowBand,
  rowListed,
  rowName,
  LEAVING_STANCES,
  occupantAttacksOnSight,
  ownRow,
  peaceOf,
  stanceHere,
  stopsToKill,
  waitOf,
  waitShort,
  type LeavingStance,
  type MobPriorityBand,
  type MobStance,
  type MobWait,
  type MobWaited,
  type RowNamed
} from '../../shared/mobRules';
import { freshSighting, partyFightHere } from '../../shared/partyEngaged';
import type { MobEntity } from '../../shared/entities';
import { sameItem } from '../../shared/items';
import { heldWeapon } from '../../shared/hands';
import { needsItsWeapon, REACH_UNKNOWN, type WeaponReach } from '../../shared/reach';
import { guardsFirst, inTheFight, protects } from '../../shared/guards';
import { weighRoom, type HazardKind, type Menace, type MenacePlayer } from '../../shared/menace';
import {
  menacePlayerOf,
  prowessSheetOf,
  rankByPriority,
  rankByVerdict,
  targetOf,
  verdictFor,
  wieldedWeapon,
  type Verdict
} from '../../shared/verdict';
import type { FightingClass } from '../../shared/prowess';
import type { MobAvoid } from '../../shared/mobs';
import { mobKey, nameAnswersTo, type WorldSpell } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';
import { BrokenFight } from './BrokenFight';
import { OffEcho } from './OffEcho';
import { NoEffect } from './NoEffect';
import { RefusedAttack, type Refused } from './RefusedAttack';
import { RowArms, type RowArmsEvents } from './RowArms';
import { AttackLast, type Reattack } from './AttackLast';
import { SilentFight } from './SilentFight';
import { DeathLook } from './DeathLook';
import type { AwaitedWeapon } from './SwapBack';
import type { FightFigures } from '../../shared/runPast';

/**
 * `notice`, and `needBook` — the spellbook never read while *Auto Choose Best
 * Spell* needs it, which whoever owns the routines answers (`Routines.askBook`)
 * — are the attack spell's too (`AttackSpellEvents`).
 */
/**
 * What opening a fight is weighed against: the monsters this character ran
 * from. Null where nothing was wired, which weighs nothing. The odds are not
 * read here (the user, 2026-10-03); they price a planned route.
 */
export interface OpeningGuard {
  fled(): readonly FledEntry[];
}

export interface AutoCombatEvents extends AttackSpellEvents, RowArmsEvents {
  /** The running loop's stop name where it opens no fight in this room (`attack: false`), else null. */
  noAttackHere?(): string | null;
  /**
   * A fight opened, or declined, and what decided it.
   *
   * Reported rather than kept: this module proposes and records nothing, the
   * rule every other decision here follows. `Publisher` holds the trace
   * because that is where the rest of it lives.
   */
  decided?(decision: EngageDecision): void;
  /**
   * Whether this character can get into the shadows at all: the class row's
   * `ClassStealth` or the race row's `RaceStealth` (todo 28; issue 12, an Elf
   * Druid), through `Errands.canHide()`.
   *
   * `undefined` or `null` is *unknown* and never refuses, the rule every
   * threshold here follows: a class the realm cannot place keeps its opener,
   * and the stealth state decides as it always did.
   */
  canHide?(): boolean | null;
  /**
   * What a monster's blow is measured against, as the session keeps it for
   * the state (`Errands.menacePlayer`), so the room's appraisal and this
   * ranking read one answer a line. Absent, it is worked out here.
   */
  menacePlayer?(state: CharacterState): MenacePlayer;
  /**
   * The attack word against `target`, typed or, where blank, chosen from the
   * class rows (`FightWords`, todo 47). Absent, the typed word stands, a
   * blank attack being the plain one. The opener is always the typed one.
   */
  attackWord?(target: string): string;
  /**
   * A round of a fight this character is in has come round (todo 00).
   *
   * Raised rather than acted on, because the round clock is this module's and
   * the decisions taken on it are not all: the equipment manager's off-round
   * invocation is one item used between swings, which is a *gear* decision
   * riding a *combat* beat. A second clock in that module would drift from
   * this one and spend a use count doing it.
   */
  round?(state: CharacterState): void;
  /**
   * Whether the character is on the ground (`Grounded.down`). The round clock
   * is armed by a monster's blow, which keeps landing on a character down,
   * and ticks on the last state it was handed, since a character down is
   * handed none (todo 760). Required: a construction that forgot it would
   * read a character down as standing.
   */
  onTheGround(): boolean;
  /**
   * Whether auto-combat is switched on for this session (`SessionSwitches`,
   * todo 20261102-1830-01): the toolbar, `@auto-combat` and *Run it* turn it
   * off for now, and nothing in the character's file does. Required, so a
   * construction cannot leave the switch unread.
   */
  combatOn(): boolean;
  /**
   * Whether the session only moves here (`SessionSwitches.combatPaused`):
   * under a timed spell the way in put on the character (todo 104), on a
   * lap's run leg or in a room it passes. Nothing here swings, to open a
   * fight or to hit back, since a round fought is a round not walked.
   */
  moveOnly(): boolean;
  /**
   * The two-hander off for a bless item's `use`, until `state` has it back in
   * hand (`AutoInvoke.weaponAwaited`), else null. Nothing here opens a fight
   * or hits back meanwhile: `a devourer` with it off was answered `Your fists
   * have no effect against this monster!` (Festus, 2026-12-24). Required, so
   * a construction cannot leave it unread.
   */
  weaponAwaited(state: CharacterState): AwaitedWeapon | null;
  /**
   * What goes back in hand after the monster a weapon was wielded for left, until
   * the pack shows it on (`EquipmentManager.owedBack`), else null. Nothing here
   * opens a fight or hits back meanwhile: Soul's put-back went with the next
   * `aa` and the server answered neither `wear` (OCI, 2026-12-28). Required,
   * as `weaponAwaited` is.
   */
  owedBack(state: CharacterState): string | null;
  /**
   * Whether a route is being walked or a loop runs. Max and Min Monsters
   * in Room count only then (issue 31, Ray, 2026-12-24 and 25): once a route
   * has arrived (at a boss, say) or the player moved by hand, neither is
   * checked. Required, so a construction cannot leave it unread.
   */
  underway(): boolean;
  /** How many times faster than the server's clocks the realm runs (`RealmSpeed`); 1 where unread. */
  realmSpeed?(): number;
  /**
   * Whether the weapon in hand can hurt `target`, from the realm's rows
   * (`weaponReach`, todo 46), or with `handRefused` once the server said the
   * hand has no effect. Undefined is unknown, which never refuses.
   */
  reach?(
    state: CharacterState,
    target: string,
    handRefused: boolean,
    wanted: string | null
  ): WeaponReach;
  /**
   * An attack that is no backstab is about to go at `target`: the fight's
   * set goes on ahead of it (`EquipmentManager.fightOpens`). A backstab keeps
   * the backstab set, which a `wear` would break the stealth of.
   */
  opens?(state: CharacterState, target: string): void;
}

/**
 * What `choose` found in the room.
 *
 * Three answers and not two, which is the same three-state shape the rest of
 * this client uses for anything it might not know: a thing to hit, a thing it
 * will not hit *and the reason*, or — returned as `null`, because there is no
 * decision to explain — an empty room.
 */
type Choice =
  | {
      target: string;
      because: string;
      /** Every monster this fight would take on, guards drawn in included: an unweighed `choose`'s (`ChooseMode`). */
      taken?: readonly RoomOccupant[];
      considered?: undefined;
      why?: undefined;
      waited?: undefined;
    }
  | {
      target: null;
      because?: undefined;
      taken?: undefined;
      considered: string;
      why: string;
      /** The first monster held back only by its row's wait (`waitingOn`). */
      waited?: MobWaited;
    };

/** What `choose` answers: the target weighed, whether one would be opened on, or the fight's crowd. */
type ChooseMode = 'weighed' | 'quarry' | 'crowd';

/** The leader's fight to join: one monster, or the whole room when the leader attacked everyone in it. */
type Assist = { kind: 'mob'; name: string; leader: string } | { kind: 'room'; leader: string };

/**
 * The word a refusal names, and every spelling the realm accepts for it.
 *
 * Transcribed from docs/greatermud/commands.md rather than computed, because
 * **the server does not do prefix matching** — every accepted abbreviation is
 * listed by hand in `Commands.cs`, `loo` is accepted while `lk` is not, and the
 * table does not follow a rule a client could infer. Two entries here are the
 * proof: `bash` also answers to `aa` and `allout`, which share no prefix with
 * it at all, and `backstab` answers *only* to `bs`, which is not a prefix of
 * itself spelled out.
 *
 * So a config that says `bs` and a refusal that says `backstab` are the same
 * verb, and matching them by prefix would silently fail to notice — leaving the
 * client announcing the character's shortcomings in the room once a round.
 */
const REFUSED_WORDS: Record<string, readonly string[]> = {
  bashing: ['aa', 'all', 'allo', 'allou', 'allout', 'bas', 'bash'],
  smashing: ['sm', 'sma', 'smas', 'smash'],
  kicking: ['ki', 'kic', 'kick'],
  punching: ['pu', 'pun', 'punc', 'punch'],
  jumpkicking: ['ju', 'jum', 'jump', 'jumpk', 'jumpki', 'jumpkic', 'jumpkick'],
  backstab: ['bs']
};

/** The skills in `REFUSED_WORDS` that swing no weapon. */
const MARTIAL_SKILLS = ['kicking', 'punching', 'jumpkicking'] as const;

/** The key every round command is queued under: one waits at a time, the latest choice (`dropWaitingRound`). */
const ROUND_ATTACK = 'round-attack';

/**
 * What the pack says is in the weapon hand, by name, or null while nothing
 * has said.
 *
 * The slot reaches the state two ways and both answer here: the listing's own
 * parenthesis (`ice crystal falchion (Weapon Hand)`, live 2026-09-11) and the
 * realm's `Worn` code where no listing has named it
 * (`CharacterTracker.slotOf`). Deliberately **not** `wieldedWeapon`, which
 * answers with the realm's pricing row and has no identity in it.
 *
 * Only an identity is wanted — has the hand changed since the server refused
 * a backstab — so a name is the whole answer and `null` is a real one.
 */
function weaponInHand(state: CharacterState): string | null {
  return heldWeapon(state.inventory.items)?.name ?? null;
}

/**
 * Whether a configured word is one of the spellings of `skill`.
 *
 * The command table's own word lists, never a prefix: `bash` also answers to
 * `aa` and `allout`, and `backstab` answers only to `bs`.
 */
function answersTo(skill: string, word: string): boolean {
  return REFUSED_WORDS[skill]?.includes(word.trim().toLowerCase()) === true;
}

/**
 * What the server blamed a refused attack on.
 *
 * Two shapes rather than a nullable name, because a weapon nobody has listed
 * yet is *not* the same claim as a refusal about the character: collapsing the
 * two made an unlistable weapon's refusal permanent, which is the bug this
 * type exists to prevent. `weapon: null` is a weapon-blamed refusal taken
 * before any listing named what was in the hand, and the first listing that
 * names one releases it.
 */
type Refusal = { blames: 'character' } | { blames: 'weapon'; weapon: string | null };

/**
 * Why no opener goes out on this swing: the monster's row puts its weapon in
 * hand (`RowArms`), or anything else (none set, spent this fight, refused, the
 * class, the shadows), each of which says itself where it is decided.
 * `firstBlow` names the first in the trace.
 */
type OpenerHeld = 'row' | 'other';

/**
 * The word the trace uses for each hazard a monster brings.
 *
 * A switch of literal lookups rather than `t(\`…${kind}\`)`, because the copy
 * coverage test cannot see through a composed key and would let a missing
 * word ship as its own key name.
 */
function hazardWord(kind: HazardKind): string {
  switch (kind) {
    case 'damage':
      return t('automation.combat.hazard.damage');
    case 'drain':
      return t('automation.combat.hazard.drain');
    case 'poison':
      return t('automation.combat.hazard.poison');
    case 'held':
      return t('automation.combat.hazard.held');
    case 'confused':
      return t('automation.combat.hazard.confused');
    case 'blinded':
      return t('automation.combat.hazard.blinded');
    case 'slowed':
      return t('automation.combat.hazard.slowed');
    case 'afraid':
      return t('automation.combat.hazard.afraid');
    case 'summon':
      return t('automation.combat.hazard.summon');
    case 'teleported':
      return t('automation.combat.hazard.teleported');
  }
}

/** Why a stance row's monster is not opened on, in the trace's words (todo 818). */
function stanceRefusal(stance: MobStance, target: string): string {
  switch (stance) {
    case 'never':
      return t('automation.combat.refusedNever', { target });
    case 'avoid':
      return t('automation.combat.refusedAvoidRow', { target });
    case 'friend':
      return t('automation.combat.refusedFriend', { target });
    case 'escape':
      return t('automation.combat.refusedEscapeRow', { target });
    case 'hangup':
      return t('automation.combat.refusedHangupRow', { target });
    default: {
      const unreachable: never = stance;
      return unreachable;
    }
  }
}

/** Why a row's monster waits for the character's health or mana before it is opened on. */
function waitRefusal(short: keyof MobWait, wait: MobWait, target: string): string {
  const percent = Math.round(wait[short] * 100);
  switch (short) {
    case 'health':
      return t('automation.combat.refusedWaitHealth', { target, percent });
    case 'mana':
      return t('automation.combat.refusedWaitMana', { target, percent });
    default: {
      const unreachable: never = short;
      return unreachable;
    }
  }
}

/** Why a monster the realm data says to avoid is not opened on. */
function avoidRefusal(avoid: MobAvoid, target: string): string {
  return t('automation.combat.refusedAvoided', { target, why: avoidWhy(avoid) });
}

/** The reason in the cards' words (the renderer's `avoidNote` reads the same keys). */
function avoidWhy(avoid: MobAvoid): string {
  switch (avoid) {
    case 'no-attacks':
      return t('automation.avoid.noAttacks');
    case 'no-experience':
      return t('automation.avoid.noExperience');
    default: {
      const unreachable: never = avoid;
      return unreachable;
    }
  }
}

/** Why nothing is opened while a monster the character leaves for stands here. */
function besideRefusal(stance: LeavingStance, target: string): string {
  switch (stance) {
    case 'escape':
      return t('automation.combat.refusedBesideEscape', { target });
    case 'hangup':
      return t('automation.combat.refusedBesideHangup', { target });
    default: {
      const unreachable: never = stance;
      return unreachable;
    }
  }
}

/** The blocks the tracker ends a fight on because the line says so. A new one is added here, or it reads as an unpaid kill. */
const STATES_AN_END: ReadonlySet<BlockType> = new Set([
  'combat-status',
  'spell-ineffective',
  'user-dies'
]);

export class AutoCombat implements SessionModule {
  /**
   * Attacks the server has refused, keyed by the word it refused, against the
   * weapon it blamed — `null` where it blamed the character.
   *
   * **The two are not the same fact, and reading them as one was a bug.** Four
   * of the five refusals are class abilities (`AttackCommand.cs` reads
   * `GetAbility`), and a class does not change; the backstab refusal reads
   * `WeaponSlot.EquippedItem.CanBackstab`, and a weapon comes off. Reported
   * 2026-09-11 from the player's own log: `bs du` holding a golden pike
   * answered `You may not backstab with this weapon!`, the pike was dropped
   * for an ice crystal falchion which backstabs perfectly well (`You surprise
   * slash practice dummy for 186 damage!` on the very next `bs`), and
   * auto-combat opened every fight for the rest of the session with plain
   * `attack` — silently, until a reconnect cleared this map.
   *
   * A weapon-blamed entry is therefore released the moment the hand holds
   * something else, out loud (`releaseWeaponRefusals`). A class-blamed one
   * survives a fight ending: re-learning it every fight would mean spending
   * the command every fight. Both go on a new connection, because a session
   * can be pointed at a different server and a different character, and the
   * two failures are not symmetric: forgetting costs one refused command and
   * corrects itself immediately, while remembering wrongly leaves a verb
   * silently never sent, for a character that can use it, with nothing on
   * screen to say why.
   */
  private readonly refused = new Map<string, Refusal>();
  /**
   * Every weapon the server refused a backstab with this session, kept after
   * the refusal itself is given back: the backstab gear set would otherwise
   * put the same weapon on before every fight to be refused again (todo 02).
   */
  private readonly cannotBackstabWith = new Set<string>();
  /** Monsters the server said the hand cannot hurt (todo 46). */
  private readonly noEffect = new NoEffect();
  /** What a monster row says to fight it with, at an opening. */
  private readonly rowArms: RowArms;
  /**
   * Rounds counted **since the last look**, for `refreshRounds`.
   *
   * Not since this fight started (2026-09-14). The setting is *rounds between
   * looks* and what it corrects is a room list going stale — which is exactly
   * what a fight ending does to it, so resetting the count there tied the
   * backstop to the event that makes it necessary. A room of four monsters
   * fought one at a time, three or four rounds each, got no look at all:
   * every fight ended before the third round was counted and took the count
   * with it. Reset when the look actually goes out, and when a room block
   * states the occupants afresh (`onCharacter`).
   */
  private rounds = 0;
  /** The fight's looks, and the answer one after unnamed deaths is owed (`deathUnnamed`). */
  private readonly look = new DeathLook();
  /** The look after deaths has its answer, and the round is chosen again on the list it commits (`lookAnswered`). */
  private lookAnswer = false;
  /** The line being read is a death sentence, so the list it shortens is not chosen again on (`crowdChanged`). */
  private deathHeard = false;
  /** Whether this block states the end of a fight; one that ends on another ended unsaid (`endedUnsaid`). */
  private endStated = false;
  private roundTimer: NodeJS.Timeout | null = null;
  /** What an Off a bare prompt left unnamed answers. */
  private readonly offEcho = new OffEcho();
  private state: CharacterState | null = null;
  /**
   * When a fight was last asked for on each monster, by name.
   *
   * **A map and not one slot** (2026-09-10, todo 07). The settled rule is *one
   * ask per monster*, and the slot could hold one: attacking the second gnoll
   * scout overwrote the first's record outright, so the first read as never
   * asked about and the client alternated `aa thin gnoll scout` and
   * `aa gnoll scout` for ever, once a prompt, with neither monster ever
   * getting a swing in. The doc and the shape behind it were the two halves of
   * a rule that had come apart.
   *
   * Pruned in `swing` rather than swept: an entry past the cooldown answers
   * nothing, and the room's occupants are the only names ever put in it.
   */
  private readonly opened = new Map<string, number>();
  /** The attacks the server said no to (`answeredNo`, `foundNothing`), not sent straight back. */
  private readonly refusedLast = new RefusedAttack();
  /** Whose attack went last: an answer to the player's is theirs (`answeredNo`). */
  private lastAttackBy: 'module' | 'player' = 'module';

  /**
   * The monster this fight is committed to, by key, until it leaves the room.
   *
   * Set by every attack this module proposes and by the player's own; cleared
   * when nothing here answers to it, by a `break`, and by `reset`. The
   * cooldown only bounds how often one monster is *asked*, so once it lapsed
   * each new attacker's first swing — the tracker files the newest first, and
   * equal verdicts tie in that order — re-opened on it: `aa saracen raider`,
   * `aa small saracen raider`, `aa fat saracen raider`, every round, the
   * three engagements cancelling one another (todo 00, 2026-09-23).
   */
  private focus: string | null = null;

  /** True once this fight's opener has been spent. */
  private openerSpent = false;
  /** Whether the held-backstab sentence has been said. See `sayOpenerNeedsStealth`. */
  private saidOpenerNeedsStealth = false;
  /** Whether the *this class cannot backstab* notice has been said this session. */
  private saidOpenerNeedsClass = false;
  /** The attack spell: what opens a fight, what the server repeats, and a round's change. */
  private readonly spell: AttackSpells;
  /** When a party member's attack is answered with this character's own (`party.attackLast`). */
  private readonly last: AttackLast;
  /** The rounds of a fight that went by with no blow of this character's. */
  private readonly silent: SilentFight;
  /**
   * The last attack or cast this module sent: its own answer is its whatever
   * the book and the realm say of the word (`offAnswering`).
   */
  private sentAttack: Proposal | null = null;
  /** Whether the server has echoed `sentAttack` yet: a line before the echo answers an earlier command. */
  private sentEchoed = true;
  /** The attack word last sent, typed or chosen (`fightWord`), so its refusal is said as the attack's. */
  private lastChosen: string | null = null;
  /**
   * A cast at a monster whose `*Combat Off*` has not yet been followed. A
   * combat spell's is the first half of its re-engagement, an instant spell's
   * breaks the fight (`BreakCombat`, no engagement: `Player.cs:6044-6049`),
   * and the realm's table cannot say which: the next line does.
   */
  private offBy: string | null = null;
  /** The fight a heal or any other command broke, hit back until it is engaged again. */
  private readonly broken = new BrokenFight(
    (who, state) => attacksFirst(who, standingOf(state), this.config.mobRules) === true
  );
  /** Set while an escape is in flight; nothing opens a fight through it. */
  private retreating = false;
  /**
   * Monsters a quest run wants dead, by `mobKey` — session-scoped, never the
   * file, and taken off again the moment the step is done. See `alsoFight`.
   */
  private readonly wanted = new Set<string>();
  /**
   * The monsters of the lap a hunt runs (`huntFor`), by `mobKey`: the hunt's
   * to set and clear, so a reconnect that carries the lap keeps them.
   */
  private hunted = new Set<string>();
  /** Until when a typed `break` keeps this from fighting. See the constant. */
  private standDownUntil = 0;
  /** Whether a step is outstanding, as of the last line. See `movePending`. */
  private movePendingNow = false;
  /**
   * The last decision written down, so the same one is not written again.
   *
   * Cleared on `reset()` with everything else: a new session's first refusal is
   * worth saying even when it repeats the last session's.
   */
  private lastDecision: string | null = null;

  constructor(
    private config: CombatConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly events: AutoCombatEvents,
    /**
     * The attack spell, which is here rather than in a rule because it is part
     * of the fight: it opens one in place of the attack verb, the server casts
     * it every round from then on, and the round clock decides when that
     * should change (`AttackSpells`). See `SpellsConfig`.
     */
    spells: SpellsConfig = DEFAULT_CONFIG.automation.spells,
    /**
     * The realm's own row for a spell it names, whole.
     *
     * The entity rather than a projection of it: a caster handed only an
     * abbreviation cannot ask what the cast will cost, and the fix for each
     * new question would be another callback threaded from `SessionManager`.
     * See `resolveSpell`.
     */
    private readonly realmSpell: (name: string) => WorldSpell | null = () => null,
    /**
     * What the *character's* side of the arithmetic needs and the stat sheet
     * does not print: the realm's `CombatLVL` and `MageryLVL` for this class,
     * and which lineage's formulas the server runs.
     *
     * Injected the way `realmSpell` is, and for the same reason: this module
     * must not hold a realm graph or a session. Defaulting to nothing means a
     * character whose class the realm cannot place ranks exactly as it did
     * before — by menace over health — rather than not ranking at all.
     */
    private readonly realmClass: () => FightingClass = () => ({
      combat: null,
      magery: null,
      crits: 0,
      family: null
    }),
    /**
     * What this realm's wire taught about its attack spells before: the ones
     * answered instantly (todo 820), so the opening an instant spell cannot
     * make is paid once per realm rather than once per connection
     * (`AttackSpells.isInstant`), and what each has no effect on, so that
     * round is paid once per realm (`AttackSpells.keep`).
     */
    spellLore: AttackSpellLore = NO_ATTACK_SPELL_LORE,
    /** The realm's spell by row id, for what one ends in (`servesOf`: a drain's heal). */
    realmSpellById: (id: number) => WorldSpell | null = () => null,
    /** What opening a fight is weighed against. See `OpeningGuard`. */
    private readonly guard: OpeningGuard | null = null
  ) {
    this.spell = new AttackSpells(
      spells,
      events,
      realmSpell,
      realmClass,
      spellLore,
      realmSpellById,
      () => this.engageCooldown,
      (state) => this.choose(state, 'crowd')?.taken ?? []
    );
    this.spell.configure(undefined, config.mobRules);
    this.rowArms = new RowArms(events, () => this.config);
    this.silent = new SilentFight(() => this.events.realmSpeed?.() ?? 1);
    this.last = new AttackLast(this.party, { notice: (m, d) => this.events.notice?.(m, d) });
  }

  /**
   * Reloaded configuration.
   *
   * `enabled` is `automation.enabled`, the master switch, kept separate because
   * turning all automation off must silence this without editing its own block
   * — somebody who wants everything to stop reaches for one setting.
   */
  configure(
    config: CombatConfig,
    enabled: boolean,
    spells?: SpellsConfig,
    party?: PartyConfig
  ): void {
    this.config = config;
    this.enabled = enabled;
    this.spell.configure(spells, config.mobRules);
    if (party) {
      this.party = party;
      this.last.configure(party);
    }
  }

  /** What the party's leader is fighting, if this character follows one and is told to help. */
  private party: PartyConfig = DEFAULT_CONFIG.automation.party;

  /**
   * The leader's target, when it is a monster standing in this room, or the
   * whole room when the leader attacked everyone in it.
   *
   * `party.engaged` is what the server last said the leader hit; the sighting
   * has to be fresh and the monster still listed, or a follower would swing at
   * something that left with the fight. Never a player — the leader may be in
   * a PvP fight, and that is theirs — and never something a row leaves alone.
   */
  private assistTarget(state: CharacterState): Assist | null {
    if (!this.party.assistLeader) return null;
    const leader = state.party.following;
    if (leader === null) return null;
    const key = Object.keys(state.party.engaged).find(
      (name) => name.toLowerCase() === leader.toLowerCase()
    );
    const seen = key === undefined ? undefined : state.party.engaged[key];
    const there = freshSighting(state, seen, Date.now(), tuning().combat.assistFreshMs);
    if (there === 'room') return { kind: 'room', leader };
    if (!there || this.leftAlone(there) || this.isPlayer(state, there.name)) return null;
    return { kind: 'mob', name: there.name, leader };
  }

  /**
   * The monster to join the leader's fight on. An area attack names none, so
   * the follower picks its own from the room by the same policy it opens a
   * fight with, and a room that policy will not have is declined with its
   * reason (todo 756).
   */
  private assisting(state: CharacterState, assist: Assist): Choice | null {
    if (assist.kind === 'mob') {
      return {
        target: assist.name,
        because: t('automation.party.reasonAssist', { leader: assist.leader, target: assist.name })
      };
    }
    const own = this.choose(state);
    if (own === null || own.target === null) return own;
    return {
      target: own.target,
      because: t('automation.party.reasonAssistRoom', { leader: assist.leader, why: own.because })
    };
  }

  /**
   * A monster seen attacking a party member, when this character is told to
   * defend the party — MegaMUD's DefendParty.
   *
   * `party.threatened` is the tracker's record of blows brought *to* each
   * member; the sighting has to be fresh and the monster still listed, under
   * the same clock the assist uses and for the same reason — a defender
   * swinging at something that left with the fight. Freshest sighting first,
   * because the monster still hitting somebody is the one worth peeling.
   * Never a player: a person attacking a member is that member's PvP fight.
   */
  private defendTarget(state: CharacterState): { name: string; member: string } | null {
    if (!this.party.defendParty) return null;
    let best: { name: string; member: string; at: number } | null = null;
    for (const [member, seen] of Object.entries(state.party.threatened)) {
      const there = freshSighting(state, seen, Date.now(), tuning().combat.assistFreshMs);
      if (!there || there === 'room' || this.leftAlone(there) || this.isPlayer(state, there.name)) {
        continue;
      }
      if (best === null || seen.at > best.at) best = { name: there.name, member, at: seen.at };
    }
    return best === null ? null : { name: best.name, member: best.member };
  }

  /** A new connection. Nothing about the last fight carries over. */
  reset(): void {
    this.wanted.clear();
    this.refused.clear();
    this.cannotBackstabWith.clear();
    this.noEffect.reset();
    this.rowArms.reset();
    this.spell.reset();
    this.last.reset();
    this.silent.reset();
    this.sentAttack = null;
    this.sentEchoed = true;
    this.lastChosen = null;
    this.refusedLast.reset();
    this.lastAttackBy = 'module';
    this.offBy = null;
    this.broken.forget();
    this.offEcho.forget();
    this.rounds = 0;
    this.look.reset();
    this.lookAnswer = false;
    this.state = null;
    this.opened.clear();
    this.focus = null;
    this.openerSpent = false;
    this.saidOpenerNeedsStealth = false;
    this.retreating = false;
    this.standDownUntil = 0;
    this.movePendingNow = false;
    this.lastDecision = null;
    this.clearRound();
  }

  dispose(): void {
    this.clearRound();
  }

  /**
   * A monster a quest step or a planned key wants dead, fought by name
   * whatever the policy says about it — `engage: none`, a disposition the
   * realm does not call hostile, a cap on health or experience. Not past the
   * three refusals that
   * are not settings (a player, something unplaced, a monster the realm is
   * sure is good), not past a stance row, and not past somebody else's
   * claim on it. Session-scoped, like `AutoLoot.alsoTake`.
   */
  alsoFight(name: string): void {
    const key = mobKey(name);
    if (key.length > 0) this.wanted.add(key);
  }

  stopFighting(name: string): void {
    this.wanted.delete(mobKey(name));
  }

  /**
   * The monsters a hunt's spot is for, fought as a quest step's are
   * (`alsoFight`) while it runs; an empty list when it ends. The engage
   * policy is about fights picked unasked; a hunt names these, as a quest
   * step does (the drunken gambler, 2026-10-04).
   */
  huntFor(names: readonly string[]): void {
    this.hunted = new Set(names.map(mobKey).filter((key) => key.length > 0));
  }

  /** Whether a room's listing names something a quest run or the hunt wants dead. */
  private wantedHere(state: CharacterState): boolean {
    if (this.wanted.size === 0 && this.hunted.size === 0) return false;
    return state.room.occupants.some((who) => canBeFought(who) && this.isWanted(who.name));
  }

  private isWanted(name: string): boolean {
    const key = mobKey(name);
    for (const set of [this.wanted, this.hunted]) {
      for (const wanted of set) if (nameAnswersTo(key, wanted)) return true;
    }
    return false;
  }

  /** Whether the player's switches let this fight at all. */
  get switchedOn(): boolean {
    return this.enabled && this.events.combatOn();
  }

  /** Whether this would hit back at a monster swinging now. */
  get willFight(): boolean {
    return this.acting && this.config.retaliate;
  }

  /**
   * Whether this fights in the room `state` shows, for the route's and the
   * lap's question of whether a fight around them will end (2026-09-23, on
   * review): acting, not stood down by a `break`, either hitting back or
   * engaging, and with something here it fights (`fightsHere`).
   * `willFight` is about hitting back alone.
   */
  wouldFight(state: CharacterState): boolean {
    return (
      this.acting &&
      !this.stoodDown &&
      (this.config.retaliate || this.config.engage !== 'none') &&
      this.fightsHere(state)
    );
  }

  /**
   * Whether anything in this room is fought or will be. The switches alone
   * held Soul for 12 hours at Crimson Fortress, Entrance (2026-12-27): 15
   * flaming zombies under a `never` row went on swinging, nothing was hit
   * back, and the lap waited for the fight to end.
   *
   * False only where every monster here is left for a reason that stands: a
   * `never` or `friend` row on one swinging, and for the rest every refusal
   * `choose` makes but a row's wait for health or mana. The character's own
   * attack, an escape under way, a person swinging, the leader's or a
   * member's fight and a room not read yet all answer yes, as they did.
   */
  private fightsHere(state: CharacterState): boolean {
    if (state.inCombat || state.combat.target !== null || this.retreating) return true;
    const swinging = [...state.combat.attackers, ...this.broken.owedIn(state)];
    if (swinging.length === 0 && !state.room.occupants.some(canBeFought)) return true;
    if (swinging.some((name) => this.answersBlow(state, name))) return true;
    if (this.assistTarget(state) !== null || this.defendTarget(state) !== null) return true;
    const { assistFreshMs } = tuning().combat;
    if (partyFightHere(state, Date.now(), assistFreshMs, this.party.defendParty)) return true;
    const opening = this.opensOn(state);
    return opening !== null && (opening.target !== null || opening.waited !== undefined);
  }

  /**
   * Whether a blow from `name` is one a fight answers: a monster hit back
   * (`hitsBack`), and a person or a monster the room does not list, which no
   * row can be read for. Without `retaliate` a listed monster is `choose`'s.
   */
  private answersBlow(state: CharacterState, name: string): boolean {
    if (this.isPlayer(state, name)) return true;
    const there = this.named(state, name);
    if (this.config.retaliate) return hitsBack(mobRuleFor(this.config.mobRules, there));
    return typeof there === 'string';
  }

  /** Whether a typed `break` still stands this down. */
  get stoodDown(): boolean {
    return Date.now() < this.standDownUntil;
  }

  /**
   * Whether this module will act at all right now: the master switch and the
   * session's auto-combat switch (`combatOn`), and nothing in a fight turns it
   * on (the user, 2026-10-02). A route, a lap and a quest run used to fight
   * with the switch off; the switch is the answer whatever the client is doing.
   */
  private get acting(): boolean {
    return this.switchedOn && !this.events.moveOnly();
  }

  /**
   * Whether a move is still waiting for its room.
   *
   * While one is, nothing here swings: a monster arriving in the room the
   * character is *leaving* used to be engaged on the way out, and the attack
   * crossed the step on the wire — the server answered `Your command had no
   * effect.` from the new room, and the wasted ask armed the cooldown that
   * then slowed the next real fight. The gate lifts when the room arrives,
   * and whatever is standing in *that* room is judged fresh.
   *
   * The moment it *began* is what is kept, because the room arriving is not
   * guaranteed and nothing else here has a clock. See `movePending`.
   */
  noteMovePending(pending: boolean): void {
    this.movePendingNow = pending;
  }

  /**
   * Whether a step this character sent is still waiting for its room.
   *
   * **Unbounded here on purpose, since 2026-09-03.** It used to keep its own
   * eight-second clock and say so when it lapsed, because a step nothing ever
   * answers held this gate shut for the rest of the session — and that is real:
   * it has shipped twice from two different sentences (the toll refusal, and
   * `You are blind.` answering a move), and the third has not been written yet.
   *
   * But this was the *only* consumer with a bound, and `pendingMoves` gates six
   * things: the escape, `Walker.start`, `LoopRunner.advance`, the walk home and
   * this. So a lost step let auto-combat recover after eight seconds and left
   * the character unable to run away, walk a route or run a loop for the rest
   * of the evening, silently. One clock in one consumer is the "two halves of
   * one gate" failure with five halves.
   *
   * The claim is bounded where it is *made* now — `Expectations.expire`, read
   * on every line — so every consumer recovers together and the client says
   * once, by name, which step it gave up on.
   */
  private get movePending(): boolean {
    return this.movePendingNow;
  }

  /**
   * The player committed a command, and two of them speak to this module.
   *
   * `break` stands auto-combat down — engaging *and* hitting back — because
   * it is the player saying stop, and the first live run of this feature
   * answered a hand-typed `break` by re-opening the same fight on the very
   * next state change. An attack takes the fight back and clears the
   * stand-down. Everything else is somebody else's command.
   */
  noteUserCommand(command: string): void {
    if (commandOf(command) === 'Break') {
      /*
       * Queued attacks go with it: an attack decided before the break and
       * sent after it is the engine overriding the player with extra steps.
       */
      this.queue.cancel((intent) => intent.coalesceKey?.startsWith('attack:') === true);
      // With it switched off nothing resumes, so the notice is not said (todo 145).
      if (this.switchedOn && Date.now() >= this.standDownUntil) {
        this.events.notice?.(t('automation.combat.standDown'));
      }
      this.standDownUntil = Date.now() + tuning().combat.breakStandoffMs;
      this.focus = null;
      return;
    }
    const state = this.state;
    if (state !== null) this.spell.castTyped(command, state);
    const aim = state === null ? undefined : attackAim(command, state, this.realmSpell);
    if (state !== null && aim !== undefined) {
      this.standDownUntil = 0;
      // The player chose what to fight, and the choice is kept the way this
      // module's own is — and how: an attack spell typed at a monster is what
      // the server repeats from then on (todo 816). An argument no monster
      // here answers to commits to nothing.
      this.spell.typed(command, state);
      this.lastAttackBy = 'player';
      const reached = occupantNamed(state.room.occupants, aim ?? '');
      const chosen = state.room.occupants.find((who) => who.kind === 'mob' && who.name === reached);
      this.focus = chosen === undefined ? null : mobKey(chosen.name);
    }
  }

  /**
   * The stranger `politeAttacks` leaves this monster to, while the sighting is
   * fresh, or null. `choose` and retaliation's joiners ask the same question.
   * A `stopToKill` row is fought whoever has claimed it (MegaMUD ignores
   * *Polite attacks* for it).
   */
  private claimOn(state: CharacterState, name: string): { by: string } | null {
    if (!this.config.politeAttacks) return null;
    if (stopsToKill(this.config.mobRules, this.named(state, name))) return null;
    const claim = state.combat.claimed[mobKey(name)];
    if (claim === undefined || Date.now() - claim.at > tuning().combat.assistFreshMs) return null;
    return claim;
  }

  /**
   * The occupant this fight is committed to, in the room's spelling, or null.
   *
   * Only while nothing has since ruled it out: a `never` or `friend` row
   * written mid-fight, or the roster calling it a person. An `avoid` one, or
   * one the character would run or hang up from, stays, since it is hit back
   * (`hitsBack`), and `choose` never offers it to open on.
   */
  private focusHere(state: CharacterState): string | null {
    if (this.focus === null) return null;
    const held = state.room.occupants.find(
      (who) => who.kind === 'mob' && mobKey(who.name) === this.focus
    );
    if (
      held === undefined ||
      !hitsBack(mobRuleFor(this.config.mobRules, held)) ||
      this.isPlayer(state, held.name)
    ) {
      return null;
    }
    return held.name;
  }

  /**
   * An escape has been queued, or the reason for one has passed.
   *
   * Told rather than worked out: the health thresholds that decide an escape live
   * in `SafetyConfig` and are not this module's to read, and duplicating them
   * would give a character two opinions about when a fight is lost.
   */
  noteRetreating(retreating: boolean): void {
    this.retreating = retreating;
    if (retreating) this.endFight();
  }

  /**
   * A line was classified.
   *
   * Two jobs: keep the round clock, and hear the two refusals that mean a verb
   * is not worth sending again. `answering` is the command the server is
   * answering (`SessionManager`'s reading of the echo), for `*Combat Off*`.
   */
  onBlock(block: Block, answering: string | null = null): void {
    this.settleOff(block, answering);
    this.offEcho.heard(answering);
    // After `settleOff`: the echo of a later attack breaks an earlier cast's Off and keeps that attack.
    if (answering !== null && answering === this.sentAttack?.command) this.sentEchoed = true;
    const owed = this.last.heard(block, this.state);
    if (owed !== null) this.reattack(owed);
    if (this.silent.heard(block)) this.attackUnanswered();
    if (this.look.heard(block)) this.lookAnswer = true;
    this.deathHeard = block.type === 'mob-dies';
    this.endStated = STATES_AN_END.has(block.type);
    const died = this.deathHeard || block.type === 'user-gain-experience';
    if (died && this.inAFight() !== null) this.look.killHeard();
    if (died) this.offEcho.killed();
    switch (block.type) {
      /*
       * An Off answering an attack is the first half of its own re-engagement
       * (`*Combat Off*`, `*Combat Engaged*`, one answer); any other ended the
       * fight, and the spell's book and what the server repeated go with it.
       * A cast's Off waits for the line after it (`offBy`).
       */
      case 'combat-status':
        this.spell.heard(block, this.state);
        if (block.groups['status'] !== 'Off') {
          this.refusedLast.engaged();
          return;
        }
        this.broken.off(this.state);
        this.offAnswered(this.offEcho.off(answering), answering);
        return;

      // The character's own death ends the fight with no Off (`Player.cs:1381`).
      case 'user-dies':
        this.spell.fightEnded();
        return;

      case 'user-hits':
        // A room's spell on a monster (`spellDamage.ts`) is nobody's round.
        if (block.groups['source'] === 'spell') return;
        this.spell.heard(block, this.state);
        this.armRound();
        this.last.roundFought();
        return;
      case 'user-misses':
      case 'mob-hits':
      case 'mob-misses':
        this.armRound();
        this.last.roundFought();
        return;

      /*
       * `Your spell has no effect on <name>.` ends this character's attack
       * with no `*Combat Off*` (`InitiateSpell`, `BreakCombat(false)`), and
       * the tracker ends the fight on it: Rayzor stood a round at 6 hit points
       * before the next tick sent the attack verb. Mid-fight the monsters are
       * owed their attack back (`noEffectBroke`), and a fight the cast was
       * opening is opened again now (`answeredNo`). The other two spellings
       * print their own Off.
       */
      case 'spell-ineffective': {
        this.spell.heard(block, this.state);
        const fighting = this.inAFight();
        const named = block.groups['target'] ?? null;
        if (fighting === null) this.answeredNo(named);
        else if (named === null) this.roundChange(fighting);
        else this.noEffectBroke();
        return;
      }
      case 'mob-dies':
        if (deathNamed(block) === null) this.deathUnnamed();
        return;
      // A fizzle answers a cast too (`TryInvokeSpell`, `Player.cs:6250`): the player's stops holding the fight.
      case 'spell-cast':
      case 'spell-resisted':
      case 'spell-failed':
      // A cast's start line, which a landing that names no caster counts after (`UnnamedCasts`, issue 37).
      case 'realm-message':
        this.spell.heard(block, this.state);
        return;
      case 'attack-refused': {
        const skill = block.groups['skill']?.toLowerCase() ?? '';
        const words = REFUSED_WORDS[skill];
        if (words === undefined || this.refused.has(skill)) return;
        /*
         * What the sentence blamed. `weapon` is on the block only for the
         * backstab refusal, which names the thing in hand rather than the
         * character — so the entry records what was in the hand and is given
         * back when the hand changes. See the field.
         *
         * `this.state` is the line before this one, because `onBlock` runs
         * ahead of the tracker: the weapon the refusal was about.
         */
        const blamed: Refusal =
          block.groups['weapon'] === undefined
            ? { blames: 'character' }
            : { blames: 'weapon', weapon: this.state === null ? null : weaponInHand(this.state) };
        this.refused.set(skill, blamed);
        if (blamed.blames === 'weapon' && blamed.weapon !== null) {
          this.cannotBackstabWith.add(blamed.weapon);
        }
        // The longest spelling, which is the one a person recognises.
        const verb = words.at(-1) ?? skill;
        /*
         * Said out loud, once: a verb the server will not take is a command
         * spent out of the budget the fight is being fought with, once a
         * fight, and nothing else on screen says why the setting is doing
         * nothing. Somebody who configured `bash` and has no bashing needs to
         * know that is the reason.
         *
         * The weapon is not named in either sentence, deliberately: the
         * server's own wording is *with this weapon*, and the pack listing the
         * client would name it from can be absent or a minute old.
         */
        // When the verb refused is the configured attack, the notice says the plain attack goes in its place.
        const fought = [this.config.attack, this.lastChosen].some(
          (word) => word !== null && answersTo(skill, word)
        );
        const standsIn = blamed.blames === 'character' && fought;
        this.events.notice?.(
          standsIn
            ? t('automation.combat.attackStandsIn', { verb, plain: PLAIN_ATTACK_VERB })
            : blamed.blames === 'character'
              ? t('automation.combat.verbRefused', { verb })
              : t('automation.combat.verbRefusedWeapon', { verb }),
          'attack-verb'
        );
        // The verb is out of the chain now, so the next attack in it goes on this line.
        if (this.inAFight() === null) this.answeredNo(null);
        return;
      }

      /*
       * `Your weapon has no effect against this monster!` opens no fight
       * (`AttackCommand.cs:467-489`): sent again, the same attack earns the
       * same line. Kept against the hand, so the monster is declined until
       * the hand changes, and the attack's wait ends here (todo 46). Not
       * echoed: the server has said it in full.
       */
      case 'attack-ineffective': {
        const target = this.focus;
        if (target === null || this.state === null || this.inAFight() !== null) return;
        this.noEffect.heard(this.rowOf(this.state, target), weaponInHand(this.state));
        this.answeredNo(null);
        return;
      }

      /*
       * `You cannot engage the ancient dragon again so soon! (42m remaining)`
       * opens no fight and spends nothing, and the same attack earns the same
       * line until the flag ends. The tracker marks the monster petrified off
       * this line (`parse/personalSpawns.ts`) after this hears it, so the
       * state held here is marked first: the next attack is decided below.
       */
      case 'attack-forbidden': {
        const target = block.groups['target'];
        if (target === undefined) return;
        if (this.state !== null) this.state = withPetrified(this.state, target);
        this.events.notice?.(
          t('automation.combat.bossFlagged', { target, left: block.groups['left'] ?? '' }),
          'boss-flag'
        );
        this.answeredNo(target);
        return;
      }

      case 'command-no-effect':
        this.foundNothing(answering);
        return;
      default:
        return;
    }
  }

  /**
   * Character state changed: decide whether to open a fight.
   *
   * Every guard here is a refusal, and they are ordered cheapest first. The
   * decision to *act* is the last line, which is the shape every safety check
   * in this codebase has: it should be possible to read down the list and see
   * exactly what would have had to be true.
   */
  onCharacter(state: CharacterState): void {
    this.observe(state);
    this.lookAfterKill();
  }

  private observe(state: CharacterState): void {
    const was = this.state;
    this.state = state;
    /*
     * A new target opens the per-target book again: the casts spent and the
     * spells found to have no effect are facts about the monster that *was* in
     * front of the character, and the next one may well take the spell the
     * last one shrugged off. MegaMUD's `ClearOnceEngaged`, read literally.
     */
    this.spell.roomSeen(was, state);
    this.spell.onTarget(state.combat.target);
    const fallen = was === null ? null : fallenTarget(was, state);
    this.broken.observe(state, was !== null && sameVisit(was.room, state.room) ? fallen : null);
    this.last.observe(state);

    if (!this.acting) return;
    if (state.phase !== 'in-game') return;
    if (was !== null) this.breakArea(was, state);

    /*
     * A verb the server refused with the weapon that is no longer in hand.
     * Above the fight, because the answer decides which verb this line's own
     * attack would go out as. See `releaseWeaponRefusals`.
     */
    this.releaseWeaponRefusals(state);

    // A fight that has ended takes its opener and its round cycle with it.
    if (was?.inCombat && !state.inCombat) {
      if (!this.endStated)
        this.endedUnsaid(was, sameVisit(was.room, state.room) && fallen !== null);
      this.endFight();
    }

    if (was) {
      // Moving on ends a break's stand-down: a fresh room is back under the
      // configured behaviour, and the thing the player broke off from is not
      // in it.
      if (was.room.name !== state.room.name) {
        this.standDownUntil = 0;
        // A new room states its own occupants, so the look the count is
        // heading towards has just happened for free.
        this.rounds = 0;
      }
      /*
       * And a new room is a new fight: a namesake in it is another monster,
       * and its room's own order decides. On the arrival count as well as the
       * name, since the desert is a thousand rooms called `Scorching Desert`.
       */
      if (!sameVisit(was.room, state.room)) {
        this.focus = null;
      }
      /*
       * A monster that left the room takes its pending attack with it, and
       * releases its engage cooldown. The cancel is what stops an attack
       * decided while it stood here from being sent at its corpse — the
       * player's held line and the burst the server releases after it can
       * put many seconds between the decision and the send. The cooldown
       * release is what keeps the *next* monster of the same name — the
       * arena spawns them back to back — engageable immediately: the
       * cooldown is a floor on asking about one individual, not a tax on
       * the species.
       */
      const present = mobCounts(state.room.occupants);
      for (const key of mobCounts(was.room.occupants).keys()) {
        const left = present.get(key) ?? 0;
        /*
         * One of the target's name leaving the room in a fight is the target
         * dying (`FightTracker.died`, on the experience line), and releases
         * the cooldown while namesakes still stand: the attack it held has
         * its answer. Festus killed an animated defender in one round, 3 s
         * after his `aa`, and stood through the other two's round before the
         * cooldown let him swing again (2026-12-06, Paradigm). With no target
         * an `aa` may still be owed its answer, so a namesake walking out
         * then keeps the cooldown.
         */
        if (left === 0 || key === fallen) this.opened.delete(key);
        if (left === 0) this.queue.cancel((intent) => intent.coalesceKey === `attack:${key}`);
      }
      // Dead or gone: the next fight is chosen afresh. A namesake still
      // standing keeps it, since `aa` switches to that one by itself.
      if (this.focus !== null && !present.has(this.focus)) this.focus = null;
      // The round's command has been chosen again: nothing is hit back or opened behind it.
      if (this.crowdChanged(was, state) || this.lookAnswered(state)) return;
    }

    this.decide(state);
  }

  /**
   * The room lists a different number of monsters while the server repeats
   * this module's room spell: the round's choice is made again now. The round
   * tick runs once, behind the round's own lines, and a look that corrects
   * the list arrives after it, so Cretin's mana storm went on for 50 mana at
   * the one bat left of six (OCI, 2026-12-12 04:16:54). Nothing is cast into
   * a room listed empty. True where a command was proposed.
   *
   * Not on a death sentence: the deaths after a room spell's landing come as
   * one burst, ended by `*Combat Off*` or by the next round, which chooses on
   * what is left. Chosen again at each death, `spir` went after the second of
   * eight cockatrices a dancing blades had killed (OCI, 2026-12-19 02:33:20).
   */
  private crowdChanged(was: CharacterState, state: CharacterState): boolean {
    if (!this.spell.repeatsArea || this.deathHeard) return false;
    const here = countMobs(state.room.occupants);
    if (here === 0 || here === countMobs(was.room.occupants)) return false;
    const fighting = this.inAFight();
    return fighting !== null && this.roundChange(fighting);
  }

  /** Hit back at what is swinging, or else open a fight on what the room offers. */
  private decide(state: CharacterState): void {
    // The room spell is on every monster here; a named attack would put one in its place.
    if (this.spell.holdsTheRoom(state)) return;
    if (this.retaliation(state)) return;
    this.engage(state);
  }

  /**
   * The server said no to the attack this module sent, before any fight
   * started: a spell with no effect on `named` (`BreakCombat(false)`) or a
   * verb the character does not know. Nothing is fighting, so the wait for
   * the attack's answer (`opened`) has its answer: it ends, and the fight is
   * decided again on this line, where the refusal just recorded moves the
   * attack to the next in the chain (the fallback spell, the attack verb,
   * the plain `a`). Rayzor's slime swung for five seconds while that wait ran
   * out (2026-10-06, paramud). An answer to the player's own attack is theirs.
   */
  private answeredNo(named: string | null): void {
    const state = this.state;
    const sent = this.ownAttack();
    if (state === null || sent === null) return;
    if (named !== null && mobKey(named) !== sent.key) return;
    this.refusedLast.refuse(sent);
    this.opened.delete(sent.key);
    if (!this.acting || state.phase !== 'in-game' || this.events.onTheGround()) return;
    this.decide(state);
  }

  /**
   * `Your command had no effect.` answering this module's own attack. The
   * tracker takes the monster out of the room on it and the re-read lists it
   * again, which ends the attack's wait each time; a second one is held here.
   */
  private foundNothing(answering: string | null): void {
    const sent = this.ownAttack();
    if (sent === null || answering !== sent.command) return;
    if (this.refusedLast.foundNothing(sent, this.engageCooldown)) {
      this.decline(sent.key, t('automation.combat.refusedFoundNothing', { command: sent.command }));
    }
  }

  /** The attack an answer now would be about, or null where the last was the player's. */
  private ownAttack(): Refused | null {
    const { state, focus: key, sentAttack: sent } = this;
    if (state === null || key === null || sent === null || this.lastAttackBy === 'player')
      return null;
    return { key, command: sent.command, hand: weaponInHand(state), at: Date.now() };
  }

  /** How long an attack on one monster waits for its answer: `engageCooldownMs` at the realm's speed. */
  private get engageCooldown(): number {
    const { engageCooldownMs, engageCooldownLeastMs } = tuning().combat;
    const speed = Math.max(1, this.events.realmSpeed?.() ?? 1);
    return Math.max(engageCooldownLeastMs, engageCooldownMs / speed);
  }

  /**
   * Hitting back at whatever is hitting this character.
   *
   * The one part of this that cannot start a fight — something is already
   * swinging — which is why it is checked before every other guard and is not
   * gated on `engage`, `maxMobs` or a walk. It *is* gated on a
   * escape in flight; see below for why that one is different. The CoffeeScript
   * engine did exactly and only this (`user.coffee`, `onMobAttacking`), and it
   * is still the most defensible thing here.
   *
   * Nothing is sent while this character already has a target: the server rolls
   * the rounds by itself, and re-engaging every status line would spend the
   * command budget on a fight already in progress.
   */
  private retaliation(state: CharacterState): boolean {
    if (!this.config.retaliate) return false;
    // The player typed `break`. The monster still swinging is what they
    // accepted by breaking off, and hitting it back re-opens the exact fight
    // they ended — measured live before this guard existed.
    if (Date.now() < this.standDownUntil) return false;
    // Mid-step, whatever is hitting this character is in a room it is
    // leaving. Swinging back crosses the move on the wire.
    if (this.movePending) return false;
    /*
     * Not even this, while an escape is in flight.
     *
     * The queue sends the escape first — it is in the `emergency` band — so an
     * attack queued behind it lands *after* the character has moved, and opens
     * a fight with whatever is standing in the room it fled into. That is the
     * exact failure "running away outranks fighting" exists to prevent, and it
     * is worse than the one the rule was written for.
     */
    if (this.retreating) return false;
    if (state.combat.target !== null) return false;
    // The player's cast is the answer to what is swinging, until the server answers it.
    if (this.spell.playerCastOwed !== null) return false;

    /*
     * Which of them, when several are swinging: the one that costs the most
     * to leave standing, weighed the way `choose` weighs a room. It used to be
     * whichever hit last, which is the order the tracker keeps them in and
     * says nothing about which is dangerous.
     *
     * Somebody hitting this character does not make them a thing to swing at
     * unasked — the roster is what says which they are — and a monster a
     * `never` or `friend` row names stays left alone; one the character would
     * run or hang up from is hit back, since the way out may be refused
     * (`hitsBack`). Anything hitting this character is in this room whatever
     * the last listing said, which is why every attacker resolves to an
     * occupant here.
     */
    const swinging: Array<{ name: string; mob?: MobEntity | undefined }> = [
      ...state.combat.attackers,
      ...this.broken.owedIn(state)
    ]
      .filter(
        (name) =>
          !this.isPlayer(state, name) &&
          hitsBack(mobRuleFor(this.config.mobRules, this.named(state, name)))
      )
      .map((name) => {
        const there = this.named(state, name);
        return { name, mob: typeof there === 'string' ? undefined : there.mob };
      });
    /*
     * A blow at a protected attacker lands on its guard, whether that guard
     * has swung yet or not (`choose`). A certain guard standing here is hit
     * first, unless attacking it could cost alignment; an attacker something
     * a row leaves alone protects is left to `choose`, which says why.
     */
    const standing = state.room.occupants.filter(
      (who) => canBeFought(who) && !swinging.some((hit) => mobKey(hit.name) === mobKey(who.name))
    );
    // Nothing swinging is nothing to hit back at; `engage` has the room.
    const [hitting] = swinging;
    if (hitting === undefined) return false;
    // Said here, since `engage` would name its own reason first (Retaliate Only).
    const unarmed = this.weaponOff(state);
    if (unarmed !== null) {
      this.decline(hitting.name, unarmed);
      return true;
    }
    // The fight already committed to is finished first, whoever swung last.
    const held = this.focusHere(state);
    if (held !== null) {
      return this.swing(held, t('automation.combat.whyStillOn', { target: held }), 'hit-back');
    }
    /*
     * And the first pick is the worst of the whole fight, not of whoever has
     * swung so far: a monster certain to attack on sight (the realm's
     * disposition, unless a row says it will not: `attacksFirst`) is in this
     * fight whether its first blow has landed yet or not, and the order the
     * blows arrive in is the order the server walks the room — which says
     * nothing about which of them costs most. Not at `engage: none`, where
     * nothing is opened unasked, and never past a refusal `choose` would make
     * of it — it has not swung, so picking it is opening on it: a stranger's
     * claim, a guard left alone that protects it, the two caps.
     */
    const me = standingOf(state);
    const { maxMonsterExperience: worth, maxTargetHealth: cap } = this.config;
    // Nothing is opened beside a monster the character leaves for (`besideStance`).
    const beside = this.besideStance(state) !== null;
    const certain = standing.filter(
      (who) =>
        this.config.engage !== 'none' &&
        !beside &&
        !this.leftAlone(who) &&
        !this.isPlayer(state, who.name) &&
        !who.uncertain &&
        who.costly === 'never' &&
        attacksFirst(who, me, this.config.mobRules) === true &&
        avoidedFor(who, this.config.mobRules) === null &&
        this.claimOn(state, who.name) === null &&
        !standing.some((guard) => this.leftAlone(guard) && protects(guard, who) !== false) &&
        !(worth > 0 && who.mob?.experience !== undefined && who.mob.experience > worth) &&
        !(cap > 0 && who.mob?.hp !== undefined && who.mob.hp > cap)
    );
    const joining: Array<{ name: string; mob?: MobEntity | undefined }> = certain.map((who) => ({
      name: who.name,
      mob: who.mob
    }));
    const pool = inTheFight<{ name: string; mob?: MobEntity | undefined }>(
      [
        ...swinging.filter(
          (hit) =>
            !standing.some((guard) => this.leftAlone(guard) && protects(guard, hit) !== false)
        ),
        ...joining,
        ...standing
          .filter((who) => !this.leftAlone(who) && who.costly === 'never')
          .filter((who) => !certain.includes(who))
      ],
      (who) => swinging.includes(who) || joining.includes(who),
      () => true
    );
    if (pool.length === 0) return false;
    const entities = pool.map((who) => who.mob);
    const menaces = this.weigh(state, entities);
    const verdicts = this.verdicts(state, menaces, entities);
    const order = rankByVerdict(verdicts);
    const [first = 0] = guardsFirst(order, pool);
    const pick = pool[first]!;
    const joined = !swinging.includes(pick) && !joining.includes(pick);
    const ward =
      joined || first !== order[0]
        ? pool.find((other) =>
            joined ? protects(pick, other) === true : protects(pick, other) !== false
          )
        : undefined;
    return this.swing(
      pick.name,
      ward === undefined
        ? this.explain(pick.name, verdicts[first] ?? null, pool.length, true)
        : t('automation.combat.whyHitBackGuard', { target: pick.name, ward: ward.name }),
      pool.length > 1 ? 'hit-back-pick' : 'hit-back'
    );
  }

  /**
   * Every monster handed in, weighed against this character's own sheet.
   *
   * The sheet's armour class, damage resistance and magic resistance are the
   * figures the server's own arithmetic runs on (`menace.ts` has the reading),
   * and the prices of the hazards that are not hit points come from
   * `tuning.menace` so a person can move them without a rebuild.
   */
  private weigh(
    state: CharacterState,
    entities: ReadonlyArray<MobEntity | undefined>
  ): Array<Menace | null> {
    const {
      held,
      confused,
      blinded,
      slowed,
      afraid,
      summon,
      teleported,
      roomWide,
      lastingTicks,
      unitFloor,
      deathOverRounds
    } = tuning().menace;
    return weighRoom(
      entities.map((entity) => entity ?? {}),
      this.events.menacePlayer?.(state) ??
        menacePlayerOf(state, this.realmClass(), (name) => this.realmSpell(name)),
      {
        held,
        confused,
        blinded,
        slowed,
        afraid,
        summon,
        teleported,
        roomWide,
        lastingTicks,
        unitFloor,
        deathOverRounds
      }
    );
  }

  /**
   * The other half of each monster's price: what it costs to **kill**.
   *
   * `menace.weight` orders by `perRound / hp`, with health standing in for the
   * time a monster takes to remove — which is only proportional to it while
   * every monster takes the same damage per round from this character. It never
   * is: two monsters with the same health, one of which this character hits
   * half as often, take twice as long and are worth killing in the other order.
   * `rankByVerdict` uses the rounds where they are knowable.
   *
   * **Read from the same function the card reads.** If the Reference card calls
   * a monster a bad fight and this picks it anyway, one of them is lying, and
   * one shared `Verdict` is the only thing that keeps them honest.
   *
   * Every input absent is the ordinary case on a realm this client does not
   * ship, and it costs nothing: `verdictFor` answers null rounds and the
   * ranking falls back to exactly the order it produced before.
   */
  private verdicts(
    state: CharacterState,
    menaces: ReadonlyArray<Menace | null>,
    entities: ReadonlyArray<MobEntity | undefined>
  ): Verdict[] {
    const { combat, magery, crits, rounds, family, attack } = this.realmClass();
    /*
     * The sheet and the target are read by the shared functions the Room card's
     * appraisal reads (`Appraisal.verdict`), so the figure the
     * engine ranks on and the figure the card draws come from one reading.
     * `targetOf` is what puts the monster's own armour into the roll; this
     * once passed `{}`, and priced every monster as unarmoured — see there.
     */
    const sheet = prowessSheetOf(state, { combat, magery, crits, rounds });
    const weapon = wieldedWeapon(state.inventory.items);
    return menaces.map((menace, index) =>
      verdictFor(menace, targetOf(entities[index]), sheet, weapon, family, attack)
    );
  }

  /**
   * Why this one — the sentence the trace and the queue's reason carry.
   *
   * One monster needs no explaining. Several do, and the figures the order
   * was decided on go into the sentence, because a number nobody can read
   * back is a decision nobody can question: *the most dangerous of 3 here
   * (18 hp a round against you, up to 4 rounds and 72 hp to kill; paralyses)*
   * is what makes "why the rat and not the ogre" answerable from the card.
   *
   * **The figures are the verdict's, because the order is.** For a day this
   * ranked on `rankByVerdict` and explained with the monster's health — the
   * figure `rankByMenace` had used and this no longer did — so the trace
   * explained a decision by a number that did not make it, which is worse
   * than a wrong sentence: it is a right-looking one.
   */
  /**
   * Why the priority list picked this one.
   *
   * Its own sentence rather than `explain`'s, because `explain` names the
   * figures the weighing decided on and the weighing did not decide this. A
   * trace that borrowed those figures would be the exact failure `explain`'s
   * own note describes: a right-looking sentence for a decision made another
   * way. Names the band, which is the thing the player wrote down and the only
   * fact that chose this monster.
   */
  private whyRanked(
    target: RoomOccupant,
    count: number,
    others: readonly RoomOccupant[],
    reversed: boolean
  ): string {
    // The reversed listing decided only where another shares the winner's band.
    if (reversed) {
      const bandOf = (who: RoomOccupant): MobPriorityBand =>
        rowBand(this.config.mobRules, who) ?? DEFAULT_MOB_PRIORITY;
      const alike = others.filter((who) => bandOf(who) === bandOf(target)).length + 1;
      if (alike > 1) {
        return t('automation.combat.whyReversed', { target: target.name, count: alike });
      }
    }
    const band = mobRuleFor(this.config.mobRules, target)?.treat;
    if (band !== undefined) {
      return count <= 1
        ? t('automation.combat.whyRankedAlone', { target: target.name, band })
        : t('automation.combat.whyRanked', { target: target.name, band, count });
    }
    /*
     * The winner is a monster no row names, which is the ordinary case: the
     * list decides whenever *anything* here is listed, and an unlisted monster
     * sits in the middle band. Saying it "ranks default" would report a band
     * the player never wrote -- `explain`'s own warning, arriving by another
     * route -- so the sentence names the listed monster that was pushed past
     * instead, which is the fact that actually decided.
     */
    const demoted = others.find((who) => mobRuleFor(this.config.mobRules, who) !== undefined);
    if (demoted === undefined) return t('automation.combat.whyInRoom');
    const its = mobRuleFor(this.config.mobRules, demoted);
    return t('automation.combat.whyRankedOver', {
      target: target.name,
      count,
      other: demoted.name,
      band: its?.treat ?? DEFAULT_MOB_PRIORITY
    });
  }

  private explain(
    target: string,
    verdict: Verdict | null,
    count: number,
    hittingBack: boolean
  ): string {
    if (count <= 1) {
      return hittingBack ? t('automation.combat.whyHitBack') : t('automation.combat.whyInRoom');
    }
    const menace = verdict?.menace ?? null;
    if (verdict === null || menace === null) {
      return t('automation.combat.whyUnweighed', { count, target });
    }
    const words = menace.hazards.map((kind) => hazardWord(kind));
    if (menace.wide) words.push(t('automation.combat.hazard.wide'));
    const figures = {
      count,
      perRound: Math.round(menace.perRound),
      costs: this.costWords(verdict, menace),
      hazards:
        words.length === 0 ? '' : t('automation.combat.hazardList', { list: words.join(', ') })
    };
    return hittingBack
      ? t('automation.combat.whyHitBackMostDangerous', figures)
      : t('automation.combat.whyMostDangerous', figures);
  }

  /**
   * What removing it costs — the second half of `explain`'s sentence.
   *
   * Rounds and health when `prowess` could say, because those are what
   * `rankByVerdict` ordered on; the monster's health when it could not,
   * because that is when the ranking fell back to `menace.weight` and the
   * health *is* the figure that decided. Each answer names the number that
   * actually made the choice.
   *
   * The rounds are rounded **up** and the word is *up to*: the figure is a
   * bound in the honest direction (`prowess.swing`), and a bound rounded down
   * stops being one. A figure with any other provenance is *about*, so that
   * the day `stated` arrives from `stat all` the sentence does not go on
   * claiming a ceiling the server has replaced with a reading.
   */
  private costWords(verdict: Verdict, menace: Menace): string {
    const { rounds, cost } = verdict;
    if (rounds === null || cost === null) {
      return t('automation.combat.costByHealth', { hp: menace.hp });
    }
    const figures = { rounds: Math.ceil(rounds.value), cost: Math.round(cost.value) };
    return rounds.from === 'bound'
      ? t('automation.combat.costBound', figures)
      : t('automation.combat.costEstimate', figures);
  }

  /**
   * Each monster here that could be fought, with what it pays and the rounds it
   * takes (`verdicts`, the reading `choose` ranks on): what a loop's leg weighs
   * a room by to walk past it (`runPast.ts` › `payingUnder`). Asked only on a leg with a line set.
   */
  fightFigures(state: CharacterState): FightFigures[] {
    const mobs = state.room.occupants.filter((who) => canBeFought(who));
    if (mobs.length === 0) return [];
    const verdicts = this.verdictsOf(state, mobs, mobs);
    return mobs.map((who, index) => ({
      name: who.name,
      exp: who.mob?.experience ?? null,
      rounds: verdicts[index]?.rounds?.value ?? null
    }));
  }

  /**
   * Whether this room holds something engage would open on.
   *
   * The walker asks this about the room the character is genuinely standing in
   * — one a step has just confirmed, or one a fresh route is planned from — and
   * holds the step out of it while the answer is yes. A wanderer met
   * mid-corridor was otherwise walked past, because engagement correctly
   * stands down while a move is unanswered.
   *
   * Every guard here is the engage path's own, so the two cannot disagree
   * about what is worth stopping for — both read `acting`, which is the
   * player's two switches. Only the move-pending guard is left out: the caller has already refused to plan
   * across an unanswered move.
   */
  quarry(state: CharacterState): boolean {
    return state.combat.target === null && (this.opensOn(state)?.target ?? null) !== null;
  }

  /**
   * The monsters here that are, or would be, in a fight with this character:
   * every one that attacks first, an unread alignment counted as one that
   * does, and every one auto-combat would open on (`quarry`'s guards,
   * `minMobs` included). A fight with another monster changes nothing: one
   * left alone before it is left alone after it. What is swinging is not
   * here, since `state.combat` names it.
   */
  foes(state: CharacterState): RoomOccupant[] {
    const taken = this.opensOn(state)?.taken ?? [];
    const me = standingOf(state);
    return state.room.occupants.filter(
      (who) =>
        canBeFought(who) &&
        (taken.includes(who) || attacksFirst(who, me, this.config.mobRules) !== false)
    );
  }

  /** The unweighed choice an opening would be made from, or null where nothing would be opened on. */
  private opensOn(state: CharacterState): Choice | null {
    if (!this.acting) return null;
    if (
      this.config.engage === 'none' &&
      this.assistTarget(state) === null &&
      this.defendTarget(state) === null &&
      !this.wantedHere(state)
    ) {
      return null;
    }
    if (this.retreating) return null;
    if (this.besideStance(state) !== null) return null;
    if (Date.now() < this.standDownUntil) return null;
    if (this.tooMany(state) !== null) return null;
    // A room under `minMobs` is declined monster by monster in `choose`, which
    // keeps a `stopToKill` one: missing, a room too small to open in held a
    // walk's beat and held `AutoSearch` for as long as the monster stood.
    // Unweighed: every fight sign asks this on every line, and which monster is not its question.
    return this.choose(state, 'quarry');
  }

  /**
   * Opening a fight with something that has not touched this character yet.
   *
   * **Every way of declining says so.** There are eleven of them, and until
   * they were written down the answer to *why did it walk past those two
   * thugs* took replaying a recorded session through a bespoke script, from
   * one line of configuration invisible in everything the client recorded.
   * `SafetyDecision`'s docblock already states the principle for the escapes;
   * this is the same principle applied to the loudest thing here.
   *
   * The gates are checked in the order they were, and the reason is *reported*
   * rather than returned early, so the trace names the first thing that
   * stopped it and the order of the code stays the order of the argument.
   * Nothing is recorded unless the room actually held something it would
   * otherwise have opened on: a refusal about an empty corridor is noise, and
   * a trace nobody can read is the terminal again.
   */
  private engage(state: CharacterState): void {
    // The leader's fight is the party's: joining it is not *opening* one, so
    // `engage: none` does not stop it. Every other gate below still applies.
    // Defending a member under attack is the same argument from the other
    // side — the monster brought the fight — and ranks below the assist:
    // following the leader is the party's chosen structure, and defending is
    // what fills in when the leader has no fight to join.
    const assist = this.assistTarget(state);
    const defend = assist === null ? this.defendTarget(state) : null;
    const joined = assist ?? defend;
    const choice: Choice | null =
      assist !== null
        ? this.assisting(state, assist)
        : defend !== null
          ? {
              target: defend.name,
              because: t('automation.party.reasonDefend', {
                member: defend.member,
                target: defend.name
              })
            }
          : this.choose(state);
    // Nothing here to open on at all. Not a refusal — there is no decision to
    // explain — so nothing is said.
    if (choice === null) return;

    /*
     * The gate outranks the policy. Both may be true at once — a route running
     * *and* nothing here worth hitting — and the gate is the one that answers
     * "why did nothing happen", because it is the one that would have stopped a
     * fight the policy was happy with.
     *
     * Named against whichever monster `choose` looked at: the target it picked
     * where it picked one, and the one it stopped on where it did not. Never
     * the room — the trace's second column is a monster, and putting a place
     * there would read as one.
     */
    const refusal = this.whyNot(state, joined !== null, choice.target);
    if (refusal !== null) {
      this.decline(choice.target ?? choice.considered, refusal);
      return;
    }
    if (choice.target === null) {
      // Something is here and the policy will not have it: a stance row, the ten
      // evil points, an uncertain disposition at `hostile`, or a monster the
      // realm does not say attacks first.
      this.decline(choice.considered, choice.why);
      return;
    }

    // A party's fight is joined whether or not the proposal got through: the
    // trace says so either way, because the decision was made.
    const swung = this.swing(
      choice.target,
      choice.because,
      assist !== null ? 'assist-leader' : defend !== null ? 'defend-party' : 'attack-target'
    );
    if (swung || joined !== null) {
      // The word the fight is fought with, typed or chosen for this monster (todo 47).
      this.note(choice.target, true, undefined, choice.because, this.attackVerb(choice.target));
    }
  }

  /**
   * The first gate that would stop a fight being opened here, or null.
   *
   * Every one of these was a bare `return`. The order is unchanged and is the
   * argument: the escapes outrank fighting, a player's `break` outranks the
   * config, an unanswered move outranks everything about the room, and the
   * numbers come last because they are the cheapest to read and the least
   * surprising to be stopped by.
   */
  private whyNot(state: CharacterState, joining: boolean, target: string | null): string | null {
    const gate = this.gateRefusal(state, joining);
    if (gate !== null) return gate;
    /*
     * Already swinging at something: the server rolls the rounds, and a second
     * `attack` on the same thing spends a command to say what it already knows.
     *
     * The test is the *target*, not `inCombat`. It used to be both, which meant
     * that killing one monster in a room holding two left the character in
     * combat with no target and no way to pick another — the fight went on and
     * the client stood in it doing nothing. A kill clears the target
     * (`CharacterTracker`, on the experience line), and this is what makes that
     * clearing worth anything.
     */
    if (state.combat.target !== null) {
      return t('automation.combat.refusedAlreadyFighting', { target: state.combat.target });
    }
    /*
     * And while something else this client already swung at is still standing
     * in this room.
     *
     * The guard above reads `combat.target`, and `aa <mob>` is answered by
     * `*Combat Off*` and then `*Combat Engaged*` — one answer arriving as two
     * blocks, with the target null between them. For that one block the room
     * looks like one nobody is fighting in, and the client opened a second
     * fight in it: the live transcript is `aa thin gnoll scout` /
     * `aa gnoll scout` alternating once a prompt for ever, each `aa` dropping
     * the fight the last one opened, neither monster ever swinging back.
     *
     * `aa` *switches* target, so a second fight opened while the first monster
     * is still standing is always waste — which makes the room the test rather
     * than the timing. It releases itself: a monster that dies or flees leaves
     * the occupant list, and the sweep in `onCharacter` drops it from `opened`
     * in the same breath, so the next fight opens with no wait at all. The
     * cooldown bounds an entry the sweep never sees.
     */
    const engaged = this.stillEngaged(state);
    if (engaged !== null) return t('automation.combat.refusedEngagedWith', { target: engaged });
    return this.roomRefusal(state, target);
  }

  /**
   * The gates on swinging at anything here, whatever the room holds: `engage:
   * none`, a run, a monster leaving or hanging up standing here, the player's
   * `break`, an unanswered step, the player's own cast still owed its answer.
   */
  private gateRefusal(state: CharacterState, joining: boolean): string | null {
    // Joining a party's fight — assisting the leader or defending a member —
    // is not *opening* one, so `engage: none` does not stop it. Nor does it
    // stop a monster a quest run was told to kill (`alsoFight`).
    if (this.config.engage === 'none' && !joining && !this.wantedHere(state)) {
      return t('automation.combat.refusedEngageNone');
    }
    // A loop stop that opens no fight (`attack: false`); one the room starts is still fought.
    const peaceful =
      joining || this.wantedHere(state) ? null : (this.events.noAttackHere?.() ?? null);
    if (peaceful !== null) return t('automation.combat.refusedNoAttackHere', { stop: peaceful });
    if (this.retreating) return t('automation.combat.refusedRetreating');
    const beside = this.besideStance(state);
    if (beside !== null) return besideRefusal(beside.stance, beside.name);
    // The player typed `break`; nothing opens a fight until they move or
    // attack, or the stand-down lapses.
    if (Date.now() < this.standDownUntil) return t('automation.combat.refusedStandDown');
    // Every realm refuses an attack while afraid (`AttackCommand`, and themajorbbs' wire).
    if (state.afflictions.afraid === 'yes') return t('automation.combat.refusedAfraid');
    // A step is unanswered: this room is being left, and a fight opened into
    // it lands behind the character.
    if (this.movePending) return t('automation.combat.refusedMovePending');
    const unarmed = this.weaponOff(state);
    if (unarmed !== null) return unarmed;
    if (this.look.owed) return t('automation.combat.refusedLookOwed');
    // The player's cast is owed its answer, which a cast sent now would share (todo 131).
    const typed = this.spell.playerCastOwed;
    if (typed !== null) return t('automation.combat.refusedPlayerCast', { spell: typed });
    return null;
  }

  /** Why nothing swings: the weapon off for a bless item's `use`, or a wielded weapon's put-back owed; else null. */
  private weaponOff(state: CharacterState): string | null {
    const awaited = this.events.weaponAwaited(state);
    if (awaited !== null) return t('automation.combat.refusedWeaponAwaited', { ...awaited });
    const owed = this.events.owedBack(state);
    return owed === null ? null : t('automation.combat.refusedOwedBack', { items: owed });
  }

  /** Whether this room is the right size to fight in, `maxMobs` and `minMobs`, or why not. */
  private roomRefusal(state: CharacterState, target: string | null): string | null {
    const here = this.tooMany(state);
    if (here !== null) {
      return t('automation.combat.refusedMaxMobs', { here, max: this.config.maxMobs });
    }
    /*
     * And the mirror: a character whose whole value is an area spell spends the
     * round and the mana on one monster for a fraction of what the spell is
     * for. MegaMUD's `MinMstrs`. Beside `maxMobs` because they are one
     * question — *is this room the right size to fight in* — asked from both
     * ends, and a room that is too small is refused for the same reason a room
     * that is too crowded is. A `stopToKill` monster is fought in it anyway
     * (MegaMUD's *Stop to kill if able*); `choose` offers no other.
     */
    const few = this.tooFew(state);
    if (
      few !== null &&
      !(target !== null && stopsToKill(this.config.mobRules, this.named(state, target)))
    )
      return few;
    return null;
  }

  /**
   * The monsters here where that is over `maxMobs`, or null. Counted only on a
   * route or a loop (`underway`, issue 31): stood still, the party is already
   * where it chose to be, and a member held back left Alanon alone with six.
   */
  private tooMany(state: CharacterState): number | null {
    if (this.config.maxMobs <= 0 || !this.events.underway()) return null;
    const here = countMobs(state.room.occupants);
    return here > this.config.maxMobs ? here : null;
  }

  /**
   * Why this room is too small to open a fight in (`minMobs`), or null. Counted
   * only on a route or a loop, as `tooMany` is: Cretin, Min Monsters 3, walked in
   * on an efreeti by hand and stood beside it once its salamanders were dead
   * (2026-12-25).
   */
  private tooFew(state: CharacterState): string | null {
    if (this.config.minMobs <= 0 || !this.events.underway()) return null;
    const here = countMobs(state.room.occupants);
    return here < this.config.minMobs
      ? t('automation.combat.refusedMinMobs', { here, min: this.config.minMobs })
      : null;
  }

  /**
   * Which thing in the room to open on, or why none of them will do.
   *
   * **By menace** — what a round beside each is expected to cost this
   * character, per hit point it has, from the realm's own attack and spell
   * columns against the character's own sheet (`src/shared/menace.ts`) — so
   * the fight that would have cost the most is the one ended first. It used to
   * be the order the room listed them, which was the only order the client had
   * any reason to believe in until the realm data could say how each one
   * fights; the listing's order survives only as the tie-break, and for
   * monsters the realm cannot weigh at all, which go first because unknown is
   * not safe.
   *
   * A named list that jumped the weighing (`prefer`, the *Attack Priority
   * List*) sat above all of this until todo 00. It went to make room for the
   * realm-wide priority list todo 01 asks for, and because the order it
   * imposed was a flat one: a name either jumped the queue or did not, where
   * what somebody means by *fight the shamans first* is a rank against the
   * weighing rather than a replacement for it.
   *
   * Every refusal below is applied *before* the weighing, not after: a
   * monster a row leaves alone is not the most dangerous thing here, it is not a
   * candidate.
   *
   * Returns `null` only when the room holds **no monster at all** — the one
   * case with no decision to explain. Where there are monsters and the policy
   * will take none of them, the first one's own reason comes back with it, so
   * the trace can say *`thug` — the realm does not say it attacks first*
   * rather than leaving somebody to guess between four settings.
   *
   * At `quarry` the answer is whether a monster would be opened on: the
   * target is the first candidate and nothing is weighed. At `crowd` it is
   * which monsters this fight takes on (`taken`, the room spell's crowd): the
   * opening-only gates (a row's wait, `minMobs`, what the kit cannot hurt)
   * are skipped, since a fight once opened is fought out below them and a
   * room spell is no weapon swing; the reach gate asks the spell path, which
   * asks this.
   */
  private choose(state: CharacterState, mode: ChooseMode = 'weighed'): Choice | null {
    const crowd = mode === 'crowd';
    const mobs = state.room.occupants.filter(canBeFought);
    if (mobs.length === 0) return null;
    const me = standingOf(state);

    // Every monster's own reason, which a guard's ward also quotes.
    const reasons = new Map<RoomOccupant, string>();
    const decline = (who: RoomOccupant, reason: string): void => {
      reasons.set(who, reason);
    };
    // The reason reported is the first monster the room listed, which is the
    // one somebody looking at the console is looking at.
    // A monster every other refusal let through, held back by its row's wait.
    const waits = new Map<RoomOccupant, MobWait>();
    const none = (): Choice | null => {
      const first = mobs.find((who) => reasons.has(who));
      // Not one a refused guard protects: the rest would end in `refusedGuarded`.
      const guarded = (who: RoomOccupant): boolean =>
        mobs.some(
          (guard) =>
            reasons.has(guard) &&
            !waits.has(guard) &&
            !bystanders.has(guard) &&
            protects(guard, who) !== false
        );
      const waited = mobs.find((who) => waits.has(who) && !guarded(who));
      return first === undefined
        ? null
        : {
            target: null,
            considered: first.name,
            why: reasons.get(first)!,
            ...(waited === undefined
              ? {}
              : { waited: { name: waited.name, wait: waits.get(waited)! } })
          };
    };
    const willing: RoomOccupant[] = [];
    /*
     * The row's wait is asked last, so a monster held back by it is one that
     * would be fought, and `Recovery` rests for nothing else. A fight once
     * opened is fought out below it: only opening asks.
     */
    const take = (who: RoomOccupant): void => {
      const held = crowd ? null : this.rowWait(state, who);
      if (held === null) {
        willing.push(who);
        return;
      }
      decline(who, held.why);
      waits.set(who, held.wait);
    };
    /*
     * Refused only because the realm does not say it starts fights: still in
     * the fight if it protects one that is attacked, since the server turns it
     * on the attacker whatever this module thinks of it (`guards.ts`).
     */
    const bystanders = new Set<RoomOccupant>();
    // A room under `minMobs` is opened in only for a `stopToKill` monster.
    const few = crowd ? null : this.tooFew(state);
    // Opened on only because the player listed it, which the reason says.
    const listed = new Set<RoomOccupant>();

    for (const who of mobs) {
      const first = this.openingRefusal(state, who);
      if (first !== null) {
        decline(who, first);
        continue;
      }
      // Past `openingRefusal`, a row is a band (`isBanded`) or absent.
      const rule = mobRuleFor(this.config.mobRules, who);
      const row = rule !== undefined && isBanded(rule) ? rule : undefined;
      // Nothing carried can hurt it and no attack spell opens on it (todo 46).
      if (
        !crowd &&
        this.reachOf(state, who.name).kind === 'cannot' &&
        !this.spellOpens(state, who.name)
      ) {
        decline(who, t('automation.combat.refusedCannotHurt', { target: who.name }));
        continue;
      }
      if (few !== null && row?.stopToKill !== true) {
        decline(who, few);
        continue;
      }
      /*
       * A quest step's monster (`alsoFight`), or the hunt's (`huntFor`), is
       * past the policy from here on:
       * the caps and the disposition are about what to pick a fight with
       * unasked, and this one was asked for by name. The refusals above it —
       * a stance row, a claim, the ten evil points, a room under `minMobs` —
       * stand.
       */
      if (this.isWanted(who.name)) {
        take(who);
        continue;
      }
      /*
       * The realm data says to leave it alone (the sleazy shopkeeper, killed
       * for nothing, 2026-10-04): opened on only once it swings, or with the
       * leader or for a member, which never reach here.
       */
      const avoid = avoidedFor(who, this.config.mobRules);
      if (avoid !== null) {
        decline(who, avoidRefusal(avoid, who.name));
        if (who.costly === 'never') bystanders.add(who);
        continue;
      }
      /*
       * Run from at about this level: not opened on again until outgrown, but
       * only where the realm says it waits to be attacked. One that attacks on
       * sight, or might, swings whether it is opened on or not, and follows:
       * festus left a large blood skeleton alone twice and took its round both
       * times (2026-10-04).
       */
      const fled =
        occupantAttacksOnSight(who, me) === false ? this.fledFrom(state, rowName(who)) : null;
      if (fled !== null) {
        decline(who, fled);
        continue;
      }
      const worth = this.config.maxMonsterExperience;
      if (worth > 0 && who.mob?.experience !== undefined && who.mob.experience > worth) {
        decline(
          who,
          t('automation.combat.refusedTooRich', {
            target: who.name,
            exp: who.mob.experience,
            cap: worth
          })
        );
        continue;
      }
      const cap = this.config.maxTargetHealth;
      if (cap > 0 && who.mob?.hp !== undefined && who.mob.hp > cap) {
        decline(
          who,
          t('automation.combat.refusedTooTough', {
            target: who.name,
            hp: who.mob.hp,
            cap
          })
        );
        continue;
      }
      /*
       * The player's row says it does not attack first — MegaMUD's *Not
       * Hostile*, opened on only at `engage: all`, its *Attack Non-Hostiles*.
       * It settles the realm's own coin toss below, and where the realm says
       * the opposite the sentence says both (todo 818).
       */
      if (peaceOf(row) !== null && this.config.engage !== 'all') {
        decline(
          who,
          occupantAttacksOnSight(who, me) === true
            ? t('automation.combat.refusedRowNotHostileOverRealm', { target: who.name })
            : t('automation.combat.refusedRowNotHostile', { target: who.name })
        );
        if (who.costly === 'never') bystanders.add(who);
        continue;
      }
      /*
       * The player listed it: MegaMUD's Enemy, attacked on sight whatever the
       * realm says of its temper (todo 856). Every refusal above still holds.
       * A row MegaMUD's table laid does not count, or every realm would open
       * on the passive monsters a Paramud priority names. A possible alignment
       * cost is not the monster's temper, so it still goes to the coin toss below.
       */
      const own = ownRow(this.config.mobRules, who);
      const mayCost = who.costly === 'sometimes' && this.config.engage === 'hostile';
      if (own !== undefined && isBanded(own) && this.config.engage !== 'none' && !mayCost) {
        if (this.config.engage !== 'all' && occupantAttacksOnSight(who, me) !== true) {
          listed.add(who);
        }
        take(who);
        continue;
      }
      /*
       * Or it *might*, because the rows sharing this name disagree. Same coin
       * toss as an uncertain disposition and settled by the same setting —
       * refusing it outright is what would have made this not work on `giant
       * rat`, which is most of what a new character fights.
       */
      const guessing = who.uncertain || who.costly === 'sometimes';
      if (guessing && this.config.engage === 'hostile') {
        decline(who, t('automation.combat.refusedUncertain', { target: who.name }));
        // A possible alignment cost is the coin toss the setting refused.
        if (who.costly === 'never') bystanders.add(who);
        continue;
      }
      if (this.config.engage !== 'all' && occupantAttacksOnSight(who, me) !== true) {
        decline(who, t('automation.combat.refusedNotHostile', { target: who.name }));
        bystanders.add(who);
        continue;
      }
      take(who);
    }

    if (willing.length === 0) {
      return none();
    }
    /*
     * Weighed with the guards it brings in, because the room's blows are the
     * unit a hazard is priced in and those guards will be swinging.
     */
    const pool = inTheFight(
      mobs,
      (who) => willing.includes(who),
      (who) => bystanders.has(who)
    );
    /*
     * A monster that something refused outright protects cannot be attacked
     * without fighting that one, so it is declined with the guard's reason,
     * and so in turn is whatever it protects. A maybe counts here: refusing
     * is the cautious answer.
     */
    const refused = new Set(mobs.filter((who) => reasons.has(who) && !bystanders.has(who)));
    const open = [...pool];
    for (let grew = true; grew;) {
      grew = false;
      for (const who of [...open]) {
        const guard = [...refused].find((other) => protects(other, who) !== false);
        if (guard === undefined) continue;
        decline(
          who,
          t('automation.combat.refusedGuarded', {
            target: who.name,
            guard: guard.name,
            why: reasons.get(guard) ?? ''
          })
        );
        refused.add(who);
        open.splice(open.indexOf(who), 1);
        grew = true;
      }
    }
    // A guard brought in for a ward that has just been declined stays out.
    const candidates = inTheFight(
      open,
      (who) => willing.includes(who),
      (who) => bystanders.has(who)
    );
    if (candidates.length === 0) {
      return none();
    }
    // `quarry` asks whether, which no weighing changes.
    if (mode !== 'weighed') return { target: candidates[0]!.name, because: '', taken: candidates };
    // The fight already committed to, while it stands. See `focus`.
    const held = this.focusHere(state);
    const committed = candidates.find((who) => who.name === held);
    if (committed !== undefined) {
      return {
        target: committed.name,
        because: t('automation.combat.whyStillOn', { target: committed.name })
      };
    }
    /*
     * The player's own order, where they stated one for something in this
     * room. It replaces the weighing rather than ranking against it — see
     * `CombatConfig.mobRules` — so `rankByVerdict` is not consulted at
     * all on this path, and the trace says the band rather than a menace
     * figure that did not make the decision. In a party with Attack In Reverse
     * Order it decides every room, the last listed first, as MegaMUD does.
     */
    const reversed = this.party.attackReverse && withAParty(state);
    const ranked = rankByPriority(candidates, this.config.mobRules, reversed);
    // Weighed only where the order is the weighing's: the whole pool, guards included.
    const kept = ranked === null ? this.verdictsOf(state, pool, candidates) : [];
    /*
     * The realm's guards outrank either order: the server hands the blow to
     * the guard whichever is named, so what it protects waits for it.
     */
    const order = ranked ?? rankByVerdict(kept);
    const [index = 0] = guardsFirst(order, candidates);
    const pick = candidates[index] ?? candidates[0]!;
    const joined = bystanders.has(pick);
    if (joined || index !== order[0]) {
      const ward = candidates.find((other) =>
        joined ? protects(pick, other) === true : protects(pick, other) !== false
      );
      if (ward !== undefined) {
        return {
          target: pick.name,
          because: joined
            ? t('automation.combat.whyGuardJoins', { target: pick.name, ward: ward.name })
            : t('automation.combat.whyGuardFirst', { target: pick.name, ward: ward.name })
        };
      }
    }
    const why =
      ranked !== null
        ? this.whyRanked(
            pick,
            candidates.length,
            candidates.filter((_, at) => at !== index),
            reversed
          )
        : this.explain(pick.name, kept[index] ?? null, candidates.length, false);
    return {
      target: pick.name,
      because: listed.has(pick) ? t('automation.combat.whyListed', { why, target: pick.name }) : why
    };
  }

  /** Each of `candidates`' verdicts, weighed in the `pool` it would be fought in. */
  private verdictsOf(
    state: CharacterState,
    pool: readonly RoomOccupant[],
    candidates: readonly RoomOccupant[]
  ): Verdict[] {
    const entities = pool.map((who) => who.mob);
    const verdicts = this.verdicts(state, this.weigh(state, entities), entities);
    return candidates.map((who) => verdicts[pool.indexOf(who)]!);
  }

  /**
   * The monster `choose` would open on here, or nothing: a macro's `{mob}`
   * (todo 83), which the player asked for and so skips the gates `quarry` adds.
   */
  pick(state: CharacterState): string | null {
    return this.choose(state)?.target ?? null;
  }

  /**
   * The monster here whose row's wait (`waitOf`) is all that keeps a fight
   * from being opened, and the wait: the walk stands beside it and `Recovery`
   * rests up to it. Null otherwise. Asked of `choose` only where some row waits.
   */
  waitingOn(state: CharacterState): MobWaited | null {
    if (!this.acting) return null;
    const rows = this.config.mobRules;
    const waits = (who: RoomOccupant): boolean =>
      who.kind === 'mob' && waitOf(mobRuleFor(rows, who)) !== null;
    if (!state.room.occupants.some(waits)) return null;
    const waited = this.choose(state)?.waited;
    if (waited === undefined) return null;
    return this.whyNot(state, false, waited.name) === null ? waited : null;
  }

  /**
   * A decision written down, once per answer rather than once per prompt.
   *
   * A status line arrives every few hundred milliseconds and the room does not
   * change between them, so an unfiltered trace would be one line per prompt —
   * the terminal again, which is the thing every readout here exists instead
   * of. Keyed on the target and the reason together: a monster walking in with
   * the same refusal behind it is worth a line, and the same monster refused
   * for the same reason on the next prompt is not.
   */
  private note(
    target: string,
    acted: boolean,
    refused?: string,
    because?: string,
    attack?: string
  ): void {
    const key = `${acted ? 'act' : 'no'}|${mobKey(target)}|${refused ?? ''}`;
    if (key === this.lastDecision) return;
    this.lastDecision = key;
    this.events.decided?.({
      at: Date.now(),
      target,
      acted,
      ...(refused === undefined ? {} : { refused }),
      ...(because === undefined ? {} : { because }),
      ...(attack === undefined ? {} : { attack })
    });
  }

  private decline(target: string, why: string): void {
    this.note(target, false, why);
  }

  /** Why a monster this character ran from is not opened on, or null. See `src/shared/fled.ts`. */
  private fledFrom(state: CharacterState, name: string): string | null {
    if (this.guard === null) return null;
    const level = state.progress.level;
    const { fledLevels: band, fledForgetMinutes } = this.config;
    const forgetMs = fledForgetMs(fledForgetMinutes);
    const entry = avoided(this.guard.fled(), name, level, { band, forgetMs, now: Date.now() });
    if (entry === null) return null;
    return entry.level === null
      ? t('automation.combat.refusedFledUnknown', { target: name })
      : t('automation.combat.refusedFled', {
          target: name,
          level: entry.level,
          until: entry.level + band
        });
  }

  /**
   * `*Combat Off*` answering a command that is not an attack: the server ended
   * the fight *for* that command, so the monster is owed its attack back now.
   *
   * The engage cooldown is for the Off half of an attack's own answer (see
   * `endFight`). An instant spell calls `BreakCombat` before its roll
   * (`Spell.cs:2082`), and a blessing lapsing mid-fight is cast into one:
   * `gbls` 167ms behind `aa dustdevil` ended the fight, the cooldown refused
   * the re-engage for four seconds, and the dustdevil's round went unanswered
   * (todo 03, 2026-09-23). Released for every monster the fight was on, which
   * `retaliation` then hits back (`BrokenFight`, todo 20); that `aa` meets no
   * fight, so it is answered by `*Combat Engaged*` alone and cannot feed itself.
   */
  private fightBrokenBy(command: string | null): void {
    if (command === null) return;
    this.owedBack();
    // A typed `break` ended it on purpose: nothing is owed back once the stand-down lapses.
    // The client's own (`FleeGoto`'s, ahead of a teleport) starts no stand-down and stays owed.
    if (commandOf(command) === 'Break' && this.stoodDown) this.broken.forget();
  }

  /** The broken fight's monsters are owed their attack, so no engage cooldown holds one back. */
  private owedBack(): void {
    for (const fought of this.broken.broke()) this.opened.delete(mobKey(fought));
    if (this.focus !== null) this.opened.delete(this.focus);
  }

  /**
   * The tracker ended the fight on a kill that paid nothing, with no `*Combat
   * Off*` (`parse/unpaidKill.ts`): what a kill's Off does is done here, the
   * look at the room for what it dropped among it. Rayzor's gate key lay unseen
   * for 39 s where the obsidian statue fell (OCI, 2026-12-28).
   */
  private endedUnsaid(was: CharacterState, killed: boolean): void {
    this.events.notice?.(t('automation.combat.killUnpaid'), 'broken-fight-owed');
    this.broken.off(was);
    // A kill with no line of its own was never heard (`unsaidHealth`).
    if (killed) this.look.killHeard();
    this.offAnswered(null, null);
  }

  /** A `*Combat Off*` answering `by`, which `OffEcho` took from before the prompt when `answering` is null. */
  private offAnswered(by: string | null, answering: string | null): void {
    if (by !== answering && by !== null)
      this.events.notice?.(t('automation.combat.offReadAs', { command: by }), 'broken-fight-owed');
    switch (this.offAnswering(by)) {
      case 'attack':
        this.look.killEnded();
        return;
      case 'cast':
        this.offBy = by;
        return;
      case 'other':
        this.look.killEnded();
        this.fightBroken(by);
        return;
    }
  }

  /**
   * What a `*Combat Off*` answers: an attack, whose own re-engagement it is
   * half of (the table's attack verbs, a configured verb the table does not
   * call one, the last melee this module sent); a cast at a monster standing
   * here, which may be either (`offBy`); or anything else, which broke the
   * fight (todo 816).
   */
  private offAnswering(command: string | null): 'attack' | 'cast' | 'other' {
    if (command === null || this.state === null) return 'other';
    const sent = this.sentAttack;
    if (sent !== null && command === sent.command) {
      return sent.action.kind === 'spell' ? 'cast' : 'attack';
    }
    if (attackAim(command, this.state, this.realmSpell) !== undefined) {
      return castAimedAt(command, this.state.spellbook, this.realmSpell) === null
        ? 'attack'
        : 'cast';
    }
    const word = (text: string): string => text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const verb = word(command);
    const target = this.state.combat.target;
    return verb === word(this.attackVerb(target)) || verb === word(this.openerWord())
      ? 'attack'
      : 'other';
  }

  /**
   * What followed a cast's Off says which it was: its engagement keeps the
   * cooldown and the spell's book; the cast's own result (`isCastResult`), or
   * the server answering another command with none, was the fight breaking,
   * as todo 03's instant spell did. Anything else is not the cast's answer
   * and is passed over: a combat spell's handler can print a guard's
   * `moves to protect` and a prompt between the two (`Player.cs:6083-6188`),
   * and any broadcast can land there (818, on 816's review). An instant cast
   * the pool cannot pay prints nothing at all (`TryInvokeSpell`), which is
   * why the next command bounds it.
   */
  private settleOff(block: Block, answering: string | null): void {
    const by = this.offBy;
    if (by === null) return;
    const engaged = block.type === 'combat-status' && block.groups['status'] === 'Engaged';
    const movedOn = answering !== null && answering !== by;
    if (!engaged && !isCastResult(block) && !movedOn) return;
    this.offBy = null;
    if (engaged) return;
    // No engagement followed the cast's Off, so it ended the fight, a kill's Off included.
    this.look.killEnded();
    this.fightBroken(by);
  }

  /**
   * A spell with no effect broke the fight. The monster is owed its attack as
   * after any break, whatever command the line answers, but the spell's book
   * stays: the monster hit back is the one the spell just failed on, and a
   * spell `keep` could not file under a realm name is ruled out only by this
   * fight's book.
   */
  private noEffectBroke(): void {
    this.broken.off(this.state);
    this.owedBack();
  }

  /** The fight broke for `command`: the spell's book goes, and the monster is owed its attack. */
  private fightBroken(command: string | null): void {
    // An attack sent after `command` and not yet echoed is the next fight's, and stays, through one Off.
    const later = this.sentAttack !== null && command !== this.sentAttack.command;
    if (later && !this.sentEchoed) {
      this.spell.earlierFightEnded();
      this.sentEchoed = true;
    } else this.spell.fightEnded();
    this.fightBrokenBy(command);
  }

  /**
   * A monster this client has swung at inside the cooldown that is still in
   * the room, or null.
   *
   * The fact behind *do not open a second fight in a room where the first is
   * still standing*. Named rather than a boolean, because the refusal says
   * which one — every way of declining a fight says so.
   */
  private stillEngaged(state: CharacterState): string | null {
    if (this.opened.size === 0) return null;
    const now = Date.now();
    const cooldown = this.engageCooldown;
    for (const who of state.room.occupants) {
      if (who.kind !== 'mob') continue;
      const asked = this.opened.get(mobKey(who.name));
      if (asked !== undefined && now - asked < cooldown) return who.name;
    }
    return null;
  }

  /**
   * Proposes one attack, at most one per target per cooldown.
   *
   * Coalesced by *intent* — one attack on one thing — and never by command
   * text, which is the rule the queue exists for. Two status lines arriving
   * while the first attack is still queued are one attack, but attacking a
   * second monster after the first died is a different intent and gets through.
   */
  private swing(target: string, why: string, decision: DecisionKind): boolean {
    const now = Date.now();
    const cooldown = this.engageCooldown;
    const key = mobKey(target);
    const asked = this.opened.get(key);
    if (asked !== undefined && now - asked < cooldown) return false;

    const state = this.state;
    // Hitting back resumes a fight a cast broke, so the round's own spell answers it (`opening`).
    const resumed = decision === 'hit-back' || decision === 'hit-back-pick';
    const blow = this.firstBlow(state, target, this.opener(state, target), why, decision, resumed);
    if (blow === null) return false;
    const { proposal, reach } = blow;
    if (blow.plain) this.lastChosen = this.fightWord(target);
    const hand = state === null ? null : weaponInHand(state);
    if (this.refusedLast.holds({ key, command: proposal.command, hand, at: now }, cooldown)) {
      return false;
    }

    // Past the cooldown an entry answers nothing, so the map holds only what
    // is still deciding something — the room's occupants, at most.
    for (const [name, at] of this.opened) if (now - at >= cooldown) this.opened.delete(name);
    this.opened.set(key, now);
    this.focus = key;
    this.openerSpent = true;
    if (state !== null) this.rowArms.arm(state, target, this.named(state, target), reach);
    // By the word that goes, whatever decided it: a reattack can owe the fight its backstab.
    const backstab = answersTo('backstab', proposal.command.split(' ')[0] ?? '');
    if (state !== null && !backstab) this.events.opens?.(state, target);
    /*
     * Not announced, unlike an escape.
     *
     * The arbiter already puts every command it sends into the terminal, and
     * the trace records this one with its reason — so a notice would be the
     * client repeating itself one line under the thing it is about, which is
     * the mistake `command-not-understood` already taught (CLAUDE.md). An escape
     * is announced because it is rare, has a cooldown, and moves the character;
     * an attack happens every fight, and a grind would be a console of them.
     */
    return this.queue.enqueue({
      command: proposal.command,
      priority: 'combat',
      coalesceKey: `attack:${key}`,
      opensFight: true,
      // Worthless if it arrives late: by then the thing has moved, died, or is
      // already fighting somebody else, and the command opens a *new* fight.
      expiresAt: now + cooldown,
      // Asked again at the send (todo 74): queued before a death, it went out in the temple.
      stillWanted: () => this.state === null || canStillHit(this.state, key),
      reason: proposal.reason,
      decision: proposal.decision,
      onSent: () => this.attackSent(proposal)
    });
  }

  /**
   * The blow that opens on `target`, or null where none can land: the opener
   * `open` allows, else the attack spell, else the attack verb. `plain` is the
   * attack verb with neither. Shared by `swing` and `reattack`.
   */
  private firstBlow(
    state: CharacterState | null,
    target: string,
    open: { verb: string } | { held: OpenerHeld },
    why: string,
    decision: DecisionKind,
    resumed = false
  ): { proposal: Proposal; reach: WeaponReach; plain: boolean } | null {
    const opener = 'verb' in open ? open.verb : null;
    // A backstab the row withheld is said in the trace, as the other holds are
    // said — and only that hold, not a spent or refused opener (818, on 816's review).
    const held = 'held' in open ? open.held : null;
    const because = held === 'row' ? t('automation.combat.whyNoBackstab', { why, target }) : why;
    /*
     * An attack spell opens the fight in place of the attack verb (todo 816):
     * the server engages on the cast and casts it every round from then on,
     * so it is the fight's first command rather than a round's. The class's
     * own opener still goes first; the round then changes to the spell.
     */
    let cast =
      opener === null && state !== null
        ? this.spell.opening(
            state,
            this.spellTarget(state, target),
            because,
            this.swingFor(state, target),
            resumed
          )
        : null;
    const verb = opener ?? this.attackVerb(target);
    if (cast === null && verb.length === 0) return null;
    // A blow the hand cannot land is not sent; a carried weapon that can goes in hand first.
    const reach = state === null ? REACH_UNKNOWN : this.openingReach(state, target, cast !== null);
    if (reach.kind === 'cannot') {
      // The opener is a blow too (`AttackCommand.cs:210`); an attack spell can still open.
      if (opener === null || state === null) return null;
      // No swing lands, so nothing is held for one (todo 54).
      cast = this.spell.opening(state, this.spellTarget(state, target), because, '');
      if (cast === null) return null;
    }
    const proposal: Proposal = cast ?? {
      command: `${verb} ${target}`,
      action: { kind: 'melee' },
      reason: t('automation.combat.reason', { why: because }),
      decision: opener === null ? decision : 'opener'
    };
    return { proposal, reach, plain: cast === null && opener === null };
  }

  private attackSent(proposal: Proposal): void {
    this.sentAttack = proposal;
    this.sentEchoed = false;
    this.lastAttackBy = 'module';
    this.spell.sent(proposal.action);
    // The room spell behind its precast, the same round: owed from the moment the precast leaves.
    if (proposal.then === undefined) return;
    this.spell.owedBehind(proposal.then.action);
    this.queueRound(proposal.then, true);
  }

  /**
   * The round's one command: a change of attack, or the room spell behind its
   * precast, which goes in the precast's own write (`Intent.rightBehind`).
   */
  private queueRound(proposal: Proposal, rightBehind = false): void {
    this.dropWaitingRound(proposal.command);
    this.queue.enqueue({
      // The realm's short name is itself the command (`castWord`), and a room
      // spell goes bare, as the wire shows it (captures/131).
      command: proposal.command,
      priority: 'combat',
      coalesceKey: ROUND_ATTACK,
      ...(rightBehind ? { rightBehind } : {}),
      expiresAt: Date.now() + tuning().combat.roundCommandExpiryMs,
      reason: proposal.reason,
      decision: proposal.decision,
      stillWanted: () => this.roundStillWanted(proposal.command, rightBehind),
      onSent: () => this.attackSent(proposal)
    });
  }

  /**
   * Drops a round command still waiting that is not `command` (null: none is
   * wanted now), said in the activity log. The queue keeps the first proposal
   * under a key, so the choice made again was thrown away: Cretin's `flas` and
   * `spir`, chosen with three crabs listed, went out after the deaths left the
   * king crab alone, and the `mete` chosen then never went (OCI, 2026-12-17).
   */
  private dropWaitingRound(command: string | null): void {
    const dropped: string[] = [];
    this.queue.cancel((intent) => {
      const stale = intent.coalesceKey === ROUND_ATTACK && intent.command !== command;
      if (stale) dropped.push(intent.command);
      return stale;
    });
    const why =
      command !== null
        ? t('automation.combat.roundReplaced', { command })
        : this.spell.playerCasting
          ? t('automation.combat.roundPlayerCasting')
          : t('automation.combat.roundUnchanged');
    for (const old of dropped) {
      this.events.notice?.(t('automation.combat.roundDropped', { command: old, why }));
    }
  }

  /**
   * The monster a spell is chosen for, as the fight or else the room knows it.
   * Its health in hit points: `TargetHealth.remaining` is a share of the bar,
   * and handed over as it was, every spell's least roll "killed" 0.6 of a
   * point (todo 54).
   */
  private spellTarget(state: CharacterState, name: string): SpellTarget {
    const key = mobKey(name);
    const fought = state.combat.target !== null && mobKey(state.combat.target) === key;
    const listed = state.room.occupants.find((who) => mobKey(who.name) === key)?.mob ?? null;
    const entity = fought ? state.combat.targetEntity : listed;
    return {
      name,
      entity,
      remaining: fought ? healthLeft(state.combat.health) : (entity?.hp ?? null)
    };
  }

  /**
   * The opener, once per fight, if one is configured, not refused, and
   * something the character can actually make right now.
   *
   * **A backstab needs stealth, and without it the server does not refuse —
   * it downgrades.** `AttackCommand.cs:408` clears `CanBackstab` and breaks
   * stealth when `bs` arrives from a character that is neither sneaking nor
   * hiding, and `Room.cs:681` then gives it an ordinary combat round: no
   * sentence, no penalty, the same blows a plain `attack` would have bought.
   * Seen in the player's own transcript of 2026-09-11, where `bs tall mutant`
   * one move after a picked door scored `You cut tall mutant for 18 damage!`
   * and nothing else, while the same command from a sneaking character scored
   * `You surprise slash …` for 186.
   *
   * So the opener is held rather than spent, and `attack` opens instead. Held
   * only against what the server has actually said: `seen` is the server
   * having printed no `Sneaking...` on a move, and `unknown` is nobody having
   * said — which never refuses, the rule every threshold in this client
   * follows. Hiding is not tracked on `Stealth` at all (no success line has
   * ever been captured for `hide`), so a hidden character reads `unknown` and
   * keeps its backstab.
   *
   * Only a verb the command table calls `backstab` is held. `ju` is an
   * opener too and has nothing to do with stealth. And a backstab is not
   * spent on a monster whose row says *no backstab* (todo 816): the fight
   * opens as it would with no opener, which is the row's whole instruction.
   */
  private opener(
    state: CharacterState | null,
    target: string
  ): { verb: string } | { held: OpenerHeld } {
    if (this.openerSpent) return { held: 'other' };
    const opener = this.openerWord();
    if (opener.length === 0) return { held: 'other' };
    if (this.isRefused(opener) || this.missesByHand(opener, target)) return { held: 'other' };
    if (answersTo('backstab', opener)) {
      const row = mobRuleFor(this.config.mobRules, this.named(state, target));
      if (row !== undefined && isBanded(row) && row.noBackstab === true) return { held: 'row' };
      /*
       * **A character that cannot hide will never land one** (todo 28,
       * 2026-09-12). `combat.opener` survives a reroll — a profile set up for
       * a Ninja was still asking for `bs` as a Mage, a Priest and a
       * Witchunter — and the notice below told each of them *why it was
       * withheld this time*, which implies it could work next time. It cannot:
       * the realm grants stealth by the class row or the race row, and this
       * reads those rows rather than the character's momentary state. Reading
       * the class alone dropped an Elf Druid's `bs` (issue 12, 2026-12-13).
       *
       * Said once and the opener dropped for the session, exactly as a verb
       * the server refuses is, because the answer will not change until the
       * player edits the setting.
       */
      if (this.neverHides()) {
        this.sayOpenerNeedsClass(opener);
        return { held: 'other' };
      }
      if (state?.stealth === 'seen') {
        this.sayOpenerNeedsStealth(opener);
        return { held: 'other' };
      }
      // A `wear` breaks stealth (`EquipCommand.cs:138,165`), so a weapon asked for by name goes in and the attack opens.
      const arms = state === null ? null : this.namedSwap(state, target);
      if (arms !== null) return { held: arms };
    }
    return { verb: opener };
  }

  /**
   * The opener a character can never use, said once a session.
   *
   * Its own sentence rather than the stealth one: *get into the shadows first*
   * is advice a Mage cannot take, and a refusal that describes a fixable
   * situation when the situation is not fixable is worse than silence.
   */
  private sayOpenerNeedsClass(verb: string): void {
    if (this.saidOpenerNeedsClass) return;
    this.saidOpenerNeedsClass = true;
    this.events.notice?.(t('automation.combat.openerWrongClass', { verb }), 'opener');
  }

  /**
   * The held backstab, said once a session.
   *
   * A refusal nobody can read did not happen — and somebody who set `bs` as
   * their opener and has `movement.sneak` off needs to be told that is why it
   * never goes out. Once, not once a fight: a sneak that fails is ordinary,
   * and a grind would be a console of this line.
   */
  private sayOpenerNeedsStealth(verb: string): void {
    if (this.saidOpenerNeedsStealth) return;
    this.saidOpenerNeedsStealth = true;
    this.events.notice?.(t('automation.combat.openerNeedsStealth', { verb }), 'opener');
  }

  /**
   * Whether the configured opener is refused this session — for the character
   * or for the weapon in hand. `AutoStealth` asks before spending a `hide` on
   * a backstab the server would not perform.
   */
  openerRefused(): boolean {
    return this.isRefused(this.openerWord());
  }

  /**
   * Whether the next fight opens with a backstab made with `weapons` in hand:
   * auto-combat is fighting, the opener is a backstab, the character can hide, the
   * server has not refused it for the character, and has not refused it with
   * one of `weapons`. A refusal blamed on some other weapon still answers yes,
   * because changing the weapon is what the backstab gear set does
   * (`EquipmentManager`), and the refusal is given back when the hand changes.
   */
  opensWithBackstab(weapons: readonly string[]): boolean {
    const opener = this.openerWord();
    if (!this.acting || !answersTo('backstab', opener) || this.neverHides()) return false;
    if (weapons.some((weapon) => this.refusesBackstabWith(weapon))) return false;
    return !this.isRefused(opener, 'character');
  }

  /** Whether the server refused a backstab with `weapon` this session (*You may not backstab with this weapon!*). */
  refusesBackstabWith(weapon: string): boolean {
    for (const refused of this.cannotBackstabWith) if (sameItem(weapon, refused)) return true;
    return false;
  }

  /**
   * What the hand can do to `target`: the server's own refusal with this hand
   * outranks the realm's `hurts` or `unknown`; a carried weapon the realm says
   * can still goes in hand, unless `swapWeapons` is off: then nothing carried
   * is taken up, and the hand cannot.
   */
  private reachOf(state: CharacterState, target: string): WeaponReach {
    const refused = this.noEffect.refuses(this.rowOf(state, target), weaponInHand(state));
    const who = this.named(state, target);
    const said =
      this.events.reach?.(state, target, refused, this.rowArms.wanted(who)) ?? REACH_UNKNOWN;
    // A row's weapon is asked for by name: `swapWeapons` does not hold it back.
    if (this.rowArms.reason(who, said) === 'reach' && !this.config.swapWeapons)
      return { kind: 'cannot' };
    return refused && said.kind !== 'swap' ? { kind: 'cannot' } : said;
  }

  /** Whether the opening puts the weapon the monster's row names in hand. */
  private namedSwap(state: CharacterState, target: string): 'row' | null {
    const why = this.rowArms.reason(this.named(state, target), this.reachOf(state, target));
    return why === 'row' ? why : null;
  }

  /**
   * The weapon an opening puts in hand. Under a spell only one asked for by
   * name goes in, for the blows after the casts, and a hand that cannot land a
   * blow holds no spell back.
   */
  private openingReach(state: CharacterState, target: string, casting: boolean): WeaponReach {
    if (!casting) return this.reachOf(state, target);
    return this.namedSwap(state, target) === null ? REACH_UNKNOWN : this.reachOf(state, target);
  }

  /** The verb a round would swing at `target`, empty where no blow of the hand lands (todo 54). */
  private swingFor(state: CharacterState, target: string): string {
    return this.reachOf(state, target).kind === 'cannot' ? '' : this.attackVerb(target);
  }

  /** Whether an attack spell would open on `target` now, as `swing` asks it (todo 46). */
  private spellOpens(state: CharacterState, target: string): boolean {
    return this.spell.opening(state, this.spellTarget(state, target), '', '') !== null;
  }

  /** The realm's class and race rows say this character never hides (todo 28); unknown is not never. */
  private neverHides(): boolean {
    return this.events.canHide?.() === false;
  }

  /**
   * The attack word, or the plain attack once the game has refused it for
   * this character: a Mage left with a Mystic's `kic` was told `You don't
   * know the first thing about kicking!` 21 times in one session and never
   * landed a blow with it (orohost, `logs/2026-10-05_14-39-59_main:722`).
   */
  private attackVerb(target: string | null): string {
    const verb = this.fightWord(target);
    return this.isRefused(verb, 'character') ? PLAIN_ATTACK_VERB : verb;
  }

  /** The attack the row for `target` names, else the one typed or chosen (`attackWord`); never blank, which sends a bare line. */
  private fightWord(target: string | null): string {
    const rowed = target === null ? null : this.rowArms.attack(this.named(this.state, target));
    const chosen = target === null ? undefined : (rowed ?? this.events.attackWord?.(target));
    const word = (chosen ?? this.config.attack).trim();
    if (word.length === 0 || this.missesByHand(word, target)) return PLAIN_ATTACK_VERB;
    return word;
  }

  /**
   * Whether `verb` is a punch, a kick or a jumpkick at a monster only its own
   * weapon hurts (`ReqToHit`): none of the three swings the weapon, so the
   * plain attack goes. On MajorMUD that is what the wire shows landing: Yang's
   * `a` with the enchanted dagger on a spectral knight (OCI, 2026-12-24).
   */
  private missesByHand(verb: string, target: string | null): boolean {
    if (target === null || this.state === null) return false;
    if (!MARTIAL_SKILLS.some((skill) => answersTo(skill, verb))) return false;
    return needsItsWeapon(mobListed(this.state.room.occupants, target)?.mob?.abilities);
  }

  /** The opener typed; blank for none. */
  private openerWord(): string {
    return this.config.opener.trim();
  }

  /**
   * Whether a configured word is one of the spellings of a refused verb, or
   * of one refused for what `blames` names when it is given.
   */
  private isRefused(word: string, blames?: Refusal['blames']): boolean {
    const spelled = word.trim().toLowerCase();
    if (spelled.length === 0) return false;
    for (const [skill, refusal] of this.refused) {
      if ((blames === undefined || refusal.blames === blames) && answersTo(skill, spelled)) {
        return true;
      }
    }
    return false;
  }

  /**
   * A refusal the server blamed on a weapon, given back because the hand
   * holds something else now.
   *
   * Said out loud for the reason the refusal itself is: the verb goes back
   * into use and somebody watching the fight should be able to read why it
   * stopped and why it started again. Once per release — the entry is gone
   * with it, and the server is welcome to refuse the new weapon too.
   */
  private releaseWeaponRefusals(state: CharacterState): void {
    if (this.refused.size === 0) return;
    const held = weaponInHand(state);
    for (const [skill, blamed] of this.refused) {
      if (blamed.blames !== 'weapon' || blamed.weapon === held) continue;
      // Nothing is in the hand and nothing was known to be: no change.
      if (held === null && blamed.weapon === null) continue;
      this.refused.delete(skill);
      this.events.notice?.(
        t('automation.combat.verbBack', { verb: REFUSED_WORDS[skill]?.at(-1) ?? skill }),
        'attack-verb'
      );
    }
  }

  /**
   * The mid-round tick: the attack spell, and now and then a fresh look.
   *
   * Both are gated on a fight this character is actually in, and nothing else
   * here is shared between them — a look is worth taking while being attacked
   * with nothing to cast at, which is exactly when the spell is not.
   */
  private round(): void {
    const state = this.inAFight();
    if (state === null) return;

    this.rounds += 1;
    this.refresh();
    this.roundChange(state);
    // And whatever else this beat is owed to. Last, because the spell is the
    // round's own command and anything riding the beat is spending what is
    // left of it.
    this.events.round?.(state);
  }

  /** The state, while this character is in a fight this module may act in; else null. */
  private inAFight(): CharacterState | null {
    const state = this.ableToFight();
    return state?.inCombat === true ? state : null;
  }

  /** The character, where auto-combat may swing at all: on, standing, in the realm, not running. */
  private ableToFight(): CharacterState | null {
    const state = this.state;
    if (!this.acting || this.events.onTheGround()) return null;
    if (state === null || state.phase !== 'in-game' || this.retreating) return null;
    return state;
  }

  /**
   * The one command a round owes the attack spell: a change of action, and
   * nothing while the server is already doing what is wanted. True where one
   * was proposed.
   *
   * Only when something has been named to cast at: a bare cast falls back to
   * the server's `LastTarget`, which after a monster dies is whatever the room
   * has left. Naming it is what keeps that from happening.
   *
   * **The server repeats the engaged spell itself** (todo 816): a combat spell
   * sets the character's attack to that spell (`Player.cs:6184`) and
   * `DoMagicRound` casts it every round while the mana lasts, so a cast sent
   * each round only re-engaged the fight it was already in, `*Combat Off*`
   * and `*Combat Engaged*` once a round. The round sends the spell when the
   * server is not repeating it, and the attack verb when the spell is spent,
   * refused or past the pool — nothing else. A `rounds` list of melee verbs
   * went on 2026-09-02 for the same reason: one engage verb starts a fight
   * and the server rolls it.
   */
  private roundChange(state: CharacterState): boolean {
    // A room spell cast bare names nobody (`opening`), so its fight is on what is swinging:
    // an attacker the room still lists first, since a death nobody could name leaves its entry;
    // else the first monster it is cast for, since a passive monster's miss names no attacker
    // (`swingingAtMe`) and Cretin's tortoises left the round unchosen (OCI, 2026-12-17 03:47:00).
    const listed = mobCounts(state.room.occupants);
    const swinging =
      state.combat.attackers.find((name) => listed.has(mobKey(name))) ??
      this.spell.roomAim(state) ??
      state.combat.attackers[0] ??
      null;
    const target = state.combat.target ?? (this.spell.repeatsArea ? swinging : null);
    if (target === null) return false;
    const verb = this.attackVerb(target);
    const change = this.spell.change(
      state,
      this.spellTarget(state, target),
      verb,
      this.swingFor(state, target)
    );
    if (change === null) {
      this.dropWaitingRound(null);
      return false;
    }
    if (change.action?.kind === 'melee') this.lastChosen = this.fightWord(target);
    this.queueRound(change);
    return true;
  }

  /**
   * The fight's own attack, at the monster a party member just attacked
   * (`AttackLast`): the backstab opener where this fight still owes one, else
   * the attack spell where one is wanted, else the attack verb. `bs` turns the
   * monster on this character exactly as `aa` does (`AttackCommand.cs:396`,
   * the same `Execute`), so sending the attack instead only threw the backstab
   * away (the user, 2026-12-08). No other opener goes, since the member's
   * attack started the fight. Whatever this character was fighting, or
   * nothing; a switch or an opening passes what any opening does
   * (`switchRefusal`) and is recorded as one. Every decline is traced. A
   * change of attack still waiting goes, since this is the same command.
   */
  private reattack(owed: Reattack): void {
    const state = this.ableToFight();
    if (state === null || this.movePendingNow) return;
    const { target, member } = owed;
    const key = mobKey(target);
    const opening = state.combat.target === null || mobKey(state.combat.target) !== key;
    const refused = this.reattackRefusal(state, target, opening);
    if (refused !== null) {
      this.decline(target, refused);
      return;
    }
    const why = t('automation.party.reasonAttackLast', { member, target });
    const open = opening ? this.backstabOwed(state, target) : { held: 'other' as const };
    const blow = this.blowAgain(state, target, open, why, 'attack-last');
    if (blow === null) return;
    const { proposal } = blow;
    // An opening or a switch is recorded as `swing` records one, so `stillEngaged` holds the room.
    if (opening) {
      this.opened.set(key, Date.now());
      this.focus = key;
      this.rowArms.arm(state, target, this.named(state, target), blow.reach);
    }
    if (proposal.decision === 'opener') this.openerSpent = true;
    this.attackAgain(target, proposal, why, 'attack-last', opening, () => this.last.sent(owed));
  }

  /** `firstBlow` for an attack sent into a fight; where none can land, that is traced. */
  private blowAgain(
    state: CharacterState,
    target: string,
    open: { verb: string } | { held: OpenerHeld },
    why: string,
    decision: 'attack-last' | 'silent-fight'
  ): ReturnType<AutoCombat['firstBlow']> {
    const blow = this.firstBlow(state, target, open, why, decision);
    if (blow === null) this.decline(target, t('automation.combat.refusedCannotHurt', { target }));
    else if (blow.plain) this.lastChosen = this.fightWord(target);
    return blow;
  }

  /** An attack at `target` whatever the fight is doing; a change of attack still waiting goes. */
  private attackAgain(
    target: string,
    proposal: Proposal,
    why: string,
    decision: 'attack-last' | 'silent-fight',
    opening: boolean,
    onSent?: () => void
  ): void {
    const key = mobKey(target);
    this.note(target, true, undefined, why, proposal.command);
    this.queue.cancel((intent) => intent.coalesceKey === ROUND_ATTACK);
    this.queue.enqueue({
      command: proposal.command,
      priority: 'combat',
      coalesceKey: decision,
      ...(opening ? { opensFight: true } : {}),
      expiresAt: Date.now() + tuning().combat.roundCommandExpiryMs,
      stillWanted: () => this.state !== null && canStillHit(this.state, key),
      reason: proposal.reason,
      decision,
      onSent: () => {
        this.attackSent(proposal);
        onSent?.();
      }
    });
  }

  /**
   * Several rounds have passed with no blow of this character's at the
   * fight's target (`SilentFight`), so the attack is sent again: the fight's
   * own, in place of one the player typed.
   */
  private attackUnanswered(): void {
    const state = this.inAFight();
    const target = state?.combat.target ?? null;
    if (state === null || target === null) return;
    const refused = this.silentRefusal(state, target);
    if (refused !== null) {
      this.decline(target, refused);
      return;
    }
    const why = t('automation.combat.whySilent', { target });
    const blow = this.blowAgain(state, target, { held: 'other' }, why, 'silent-fight');
    if (blow === null) return;
    const { command } = blow.proposal;
    this.events.notice?.(t('automation.combat.silentFight', { target, command }), 'silent-fight');
    this.attackAgain(target, blow.proposal, why, 'silent-fight', false);
  }

  /**
   * Why an attack that never swung is not sent again, or null: a person, a
   * monster gone or never hit back (`hitsBack`), any gate on swinging. A
   * spell the server repeats is not sent again: an area spell's landing need
   * not name its caster, so its silence proves nothing.
   */
  private silentRefusal(state: CharacterState, target: string): string | null {
    if (this.isPlayer(state, target)) return t('automation.combat.refusedPerson', { target });
    const who = mobListed(state.room.occupants, target);
    if (who === undefined) return t('automation.party.attackLastNotHere', { target });
    const row = mobRuleFor(this.config.mobRules, who);
    if (row !== undefined && !isBanded(row) && !hitsBack(row)) {
      return stanceRefusal(row.treat, target);
    }
    if (this.spell.repeatsSpell) return t('automation.combat.refusedSilentSpell');
    return this.gateRefusal(state, true);
  }

  /** `opener`, with any opener but a backstab held: the member's attack started the fight. */
  private backstabOwed(
    state: CharacterState,
    target: string
  ): { verb: string } | { held: OpenerHeld } {
    const open = this.opener(state, target);
    return 'verb' in open && !answersTo('backstab', open.verb) ? { held: 'other' } : open;
  }

  /**
   * Why a member's monster is not attacked last, or null: a person, a row that
   * leaves it alone, a repeated area spell a named attack would replace; and
   * where this character is not already on it, every gate an opening passes,
   * the room's size, a stranger's claim, the ten evil points and its row's wait.
   */
  private reattackRefusal(state: CharacterState, target: string, opening: boolean): string | null {
    if (this.isPlayer(state, target)) return t('automation.party.attackLastPerson', { target });
    const who = mobListed(state.room.occupants, target);
    if (who === undefined) return t('automation.party.attackLastNotHere', { target });
    const row = mobRuleFor(this.config.mobRules, who);
    // A stance row, as `choose` declines it.
    if (row !== undefined && !isBanded(row)) return stanceRefusal(row.treat, target);
    if (this.spell.repeatsArea) return t('automation.party.attackLastArea', { target });
    if (!opening) return null;
    return (
      this.gateRefusal(state, true) ??
      this.roomRefusal(state, target) ??
      this.openingRefusal(state, who) ??
      this.rowWait(state, who)?.why ??
      null
    );
  }

  /**
   * The first of `choose`'s refusals of one monster, which any opening on it
   * passes: a stance row, somebody outside the party already fighting it
   * (MegaMUD's *PoliteAttacks*; the tracker's `combat.claimed`, aged on the
   * clock a sighting of the leader's target is), and the ten evil points a
   * certain alignment cost would spend, only with `attackCostly`.
   */
  private openingRefusal(state: CharacterState, who: RoomOccupant): string | null {
    const row = mobRuleFor(this.config.mobRules, who);
    if (row !== undefined && !isBanded(row)) return stanceRefusal(row.treat, who.name);
    const claim = this.claimOn(state, who.name);
    if (claim !== null) {
      return t('automation.combat.refusedClaimed', { target: who.name, player: claim.by });
    }
    if (who.costly === 'always' && !this.config.attackCostly) {
      return t('automation.combat.refusedCostly', { target: who.name });
    }
    return null;
  }

  /** The monster's row waiting for health or mana this character is short of, and why; null where it does not. */
  private rowWait(state: CharacterState, who: RoomOccupant): { wait: MobWait; why: string } | null {
    const wait = waitOf(mobRuleFor(this.config.mobRules, who));
    const short = wait === null ? null : waitShort(wait, state.vitals);
    return wait === null || short === null
      ? null
      : { wait, why: waitRefusal(short, wait, who.name) };
  }

  /** `break` for the area spell once nothing here is left to cast it at (`AttackSpells.breakArea`). */
  private breakArea(was: CharacterState, state: CharacterState): void {
    const stop = this.spell.breakArea(was, state);
    if (stop === null) return;
    // The break replaces any change of attack still waiting: it would go out at a room with nothing to fight.
    this.queue.cancel((intent) => intent.coalesceKey === ROUND_ATTACK);
    this.queue.enqueue({
      command: stop.command,
      priority: 'combat',
      coalesceKey: 'break-area',
      expiresAt: Date.now() + tuning().combat.roundCommandExpiryMs,
      reason: stop.reason,
      stillWanted: () => this.state !== null && stop.stillWanted(this.state),
      onSent: () => this.spell.fightEnded()
    });
  }

  /**
   * Re-read the room every `refreshRounds` rounds.
   *
   * A fight is where the room list goes stale fastest and matters most, and
   * where the client used to be at its most confidently wrong: a monster it
   * had killed stayed in the list, so it went on attacking it once a round
   * while a second monster it had never heard of hit it thirty times.
   *
   * The server volunteers most of the corrections — an arrival is a sentence
   * and a death is an experience line, and both are read now — so this is a
   * backstop rather than the source. It goes out in the `probe` band, below
   * walking and below the player, and it is coalesced by intent: a burst of
   * rounds is one read, never a queue of them.
   *
   * **`REREAD_ROOM`, not `l`.** A look announces itself to everybody in the
   * room; a bare Enter prints the same block silently. Once every few rounds
   * for as long as a fight lasts, that difference is a running commentary on
   * this character delivered to whoever else is standing there — see the
   * constant.
   */
  private refresh(): void {
    const every = this.config.refreshRounds;
    if (every <= 0 || this.rounds < every) return;
    this.reread();
  }

  /**
   * A death sentence the room could not put a name to (`mob-dies` with
   * `mobs`): the list holds a monster that is dead, and only the room can say
   * which, so in a fight the look is taken now instead of at its round. Not
   * with `refreshRounds` 0, which is the player's word that no look is taken,
   * and not once the sentences have emptied the list, which is all a cast
   * that engaged nothing gets (`UnsettledDeaths`).
   */
  private deathUnnamed(): void {
    const state = this.inAFight();
    if (this.config.refreshRounds <= 0 || state === null) return;
    // One look a listing: a room spell's kills are a sentence each, in one burst.
    if (!this.look.wanted(state.room.occupants)) return;
    this.look.asked();
    const offered = this.reread(() => {
      const wanted = this.state !== null && countMobs(this.state.room.occupants) > 0;
      if (!wanted) this.look.dropped();
      return wanted;
    });
    if (!taken(offered)) this.look.dropped();
  }

  /**
   * After the `*Combat Off*` ending a fight this character killed in, the
   * room is looked at again, behind the next attack and with nothing waiting
   * for it (Ray, 2026-12-21). The list the room's own lines keep is what the
   * next attack goes on, at once; the look is the backstop for what they
   * missed, a monster another summoned or dragged out. Offered after the
   * line's own decision, so the Enter never goes ahead of the attack. Ragtop's
   * maxed character attacked a fierce dark goblin it had killed (themajorbbs);
   * that attack still goes, and the Enter's answer corrects the list for the
   * one after it. Not with `refreshRounds` 0, not over a look already owed,
   * and only in the game with auto-combat acting, so it never lands on a menu.
   */
  private lookAfterKill(): void {
    if (!this.look.lookDue() || this.config.refreshRounds <= 0 || this.look.owed) return;
    if (!this.acting || this.state?.phase !== 'in-game') return;
    this.reread();
  }

  /**
   * The look after unnamed deaths has its answer, so the round's choice is
   * made again on the list it committed (on its exits line, so after the
   * block). One made while the look was owed was dropped at its send
   * (`roundUnwanted`), and where the sentences had already taken the dead
   * off the list, the answer lists the same count and `crowdChanged` does not
   * run: 726 cheaper finishing spells were chosen and none went (Cretin, OCI
   * 2026-12-17). Nothing is cast into a room listed empty. True where a
   * command was proposed.
   */
  private lookAnswered(state: CharacterState): boolean {
    if (!this.lookAnswer) return false;
    this.lookAnswer = false;
    if (countMobs(state.room.occupants) === 0) return false;
    const fighting = this.inAFight();
    return fighting !== null && this.roundChange(fighting);
  }

  /**
   * Whether the round's command is still the fight's at its send: no look
   * owed after unnamed deaths (`DeathLook`), and a fight on unless it is the
   * room spell behind its precast, which goes before the server engages. A
   * dark room lists nobody through a fight, so the list's length cannot say
   * it is over. A drop is said, once, since the queue asks only at the send.
   */
  private roundStillWanted(command: string, rightBehind: boolean): boolean {
    const why = this.roundUnwanted(rightBehind);
    if (why === null) return true;
    this.events.notice?.(t('automation.combat.roundDropped', { command, why }));
    return false;
  }

  private roundUnwanted(rightBehind: boolean): string | null {
    const state = this.state;
    if (state === null) return t('automation.combat.roundDroppedOff');
    if (this.look.owed) return t('automation.combat.refusedLookOwed');
    if (!rightBehind && !state.inCombat) return t('automation.combat.roundDroppedOff');
    return null;
  }

  /** The fight's look at the room, one however many ask. */
  private reread(stillWanted?: () => boolean): Offered {
    return this.queue.offer({
      command: REREAD_ROOM,
      priority: 'probe',
      coalesceKey: 'combat-refresh',
      // A read that arrives after the fight is a read of a room nothing is
      // deciding anything about.
      expiresAt: Date.now() + tuning().combat.roundCommandExpiryMs,
      reason: t('automation.combat.reasonRefresh'),
      decision: 'room-refresh',
      // Only a look that went out spends the count (todo 833). Held by the
      // player's half-typed line or refused, the rounds it waited through are
      // still rounds without a look.
      onSent: () => {
        this.rounds = 0;
        this.look.sent(this.state?.room.occupants ?? null);
      },
      ...(stillWanted === undefined ? {} : { stillWanted })
    });
  }

  private armRound(): void {
    this.clearRound();
    /*
     * Nothing to do on the tick means no tick at all. Two reasons to arm one:
     * a look, and a spell to start or to stop.
     */
    if (this.config.refreshRounds <= 0 && !this.spell.ticks) return;
    this.roundTimer = setTimeout(() => {
      this.roundTimer = null;
      this.round();
    }, tuning().combat.roundMs);
    this.roundTimer.unref?.();
  }

  private clearRound(): void {
    if (!this.roundTimer) return;
    clearTimeout(this.roundTimer);
    this.roundTimer = null;
  }

  /**
   * The fight is over, however it ended.
   *
   * The opener is available again. **Not the round count**, which is rounds
   * since the last look rather than rounds of this fight — see the field. Nor
   * the refusals: a class that cannot bash still cannot bash in the *next* fight,
   * and re-learning it every fight would mean announcing it in the room every
   * fight. A new connection does clear them — see the field.
   *
   * **Nor the engage cooldown.** Re-attacking makes the server print
   * `*Combat Off*` and `*Combat Engaged*` as one answer, and clearing the
   * cooldown on the Off half armed the very next state change to ask again —
   * a self-sustaining loop at round-trip speed, ~10 wasted attacks a second,
   * each one resetting the character's own combat round (captured live,
   * 2026-08-26). The cooldown is released when its *monster* goes — the
   * vanish sweep in `onCharacter` — which is the event that actually makes a
   * fresh ask worth anything. **Nor the spell's book**, for the same pair: an
   * attack spell cast into a fight answers with it, so the casts counted and
   * the spells refused go only on an Off that answers no attack (`onBlock`).
   */
  private endFight(): void {
    this.openerSpent = false;
    this.clearRound();
  }

  /**
   * Whether a row says not to open on this monster: every stance (`never`,
   * `avoid`, `friend`, `escape`, `hangup`; `leavesAlone`).
   *
   * The refusal the flat `combat.avoid` list used to be — one reading, because
   * it is asked from the assist, the defence, retaliation's joiners and the
   * guards, and copies of it are how one of them comes to disagree. Keyed on
   * both sides, since a row typed on the settings screen has not been through
   * the normalizer yet and the list must mean the same thing while it is being
   * written as after it is saved.
   */
  private leftAlone(who: RowNamed): boolean {
    return leavesAlone(mobRuleFor(this.config.mobRules, who));
  }

  /** The monster listed here under a name, which carries the realm's row name, else the bare name. */
  private named(state: CharacterState | null, name: string): RowNamed {
    return (state === null ? undefined : mobListed(state.room.occupants, name)) ?? name;
  }

  /** The realm's row behind a name listed here, else the name: a refusal holds for every spawn. */
  private rowOf(state: CharacterState, name: string): string {
    return rowListed(state.room.occupants, name);
  }

  /**
   * A monster whose row says to leave the room or the realm, while one stands
   * here: no fight is opened beside it (MegaMUD's *any other monsters are
   * ignored*). Hitting back is not opening, so retaliation is not asked.
   */
  private besideStance(state: CharacterState): { name: string; stance: LeavingStance } | null {
    for (const stance of LEAVING_STANCES) {
      const name = stanceHere(state.room.occupants, this.config.mobRules, stance);
      if (name !== null) return { name, stance };
    }
    return null;
  }

  private isPlayer(state: CharacterState, name: string): boolean {
    const key = name.trim().toLowerCase();
    if (state.online.some((entry) => entry.name.toLowerCase() === key)) return true;
    return state.room.occupants.some(
      (who: RoomOccupant) => who.kind === 'player' && who.name.toLowerCase() === key
    );
  }
}

/**
 * Whether an attack queued on `key` still has somebody to hit (todo 74): the
 * character standing, and the monster in the room it is in or swinging at it. The server refuses
 * the rest (*You may not do that while you are mortally wounded!*, *Your
 * command had no effect.*), and both went out after Soul died to a mad wizard.
 */
export function canStillHit(state: CharacterState, key: string): boolean {
  if (state.mortallyWounded || (state.vitals.hp !== null && state.vitals.hp <= 0)) return false;
  return (
    state.room.occupants.some((who) => mobKey(who.name) === key) ||
    state.combat.attackers.some((name) => mobKey(name) === key)
  );
}
