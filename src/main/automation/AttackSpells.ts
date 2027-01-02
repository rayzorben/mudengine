/**
 * The attack spell: which one a fight is fought with, what the server is
 * repeating, and the one command a round owes when that should change.
 *
 * Out of `AutoCombat` (todo 816), which asks it what to open a fight with and
 * what a round sends. A combat spell engages its target and the server casts
 * it every round from then on, unasked, for as long as the mana lasts
 * (`Player.cs:6188`, `DoMagicRound`; MajorMUD capture 168, one `fist st` and
 * nine earthfists; GreaterMUD wire, vaelor2 2026-09-01). So a spell opens the
 * fight in place of the attack verb, a round sends only a change of action,
 * and the server's own repeats are what the casts are counted on. The rules:
 * `mudengine-automation` › `parts/combat.md` › *An attack spell opens the
 * fight, and the server casts it every round*.
 */
import { CastsInFlight } from './CastsInFlight';
import { canPayFor } from './mana';
import { countMobs } from './RuleEngine';
import { DrainWhenHurt } from './DrainWhenHurt';
import { killCasting } from './killCasting';
import { RoomPrecast } from './RoomPrecast';
import { roomCrowd, RoomSpells } from './RoomSpells';
import { SpellHold, spellTargetRow } from './SpellHold';
import { UnnamedCasts, type UnnamedSpell } from './UnnamedCasts';
import { t } from '../app/i18n';
import { castAimedAt, typedCast } from '../../shared/aim';
import type { Block } from '../../shared/blocks';
import { sameVisit, type CharacterState, type RoomOccupant } from '../../shared/character';
import { untilFightEnds } from '../../shared/pills';
import { capitalised } from '../../shared/values';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { attackChain } from './attackChain';
import { BREAK } from '../../shared/commands';
import type { SpellsConfig } from '../../shared/config';
import { NO_ATTACK_SPELL_LORE, type AttackSpellLore } from '../../shared/lore';
import { isBanded, mobRuleFor, type MobCast, type MobRule } from '../../shared/mobRules';
import type { MobEntity } from '../../shared/entities';
import {
  castAnnounced,
  castNamed,
  resolveSpell,
  sameSpell,
  spellCost,
  spellingsOf
} from '../../shared/spellcraft';
import { spellKey } from '../../shared/spell-messages';
import { spellReaches } from '../../shared/spellReach';
import {
  chooseAttackSpell,
  keptNoEffect,
  spellTargetOf,
  type NoEffectOn,
  type SpellChoice,
  type SpellChoiceRefusal
} from '../../shared/spellchoice';
import type { FightingClass } from '../../shared/prowess';
import { prowessSheetOf } from '../../shared/verdict';
import { mobKey, type WorldSpell } from '../../shared/world';

/**
 * What the server does each round of this character's fight, as the commands
 * left it, and whose command a spell was: the player's is theirs to change.
 */
export type Action =
  { kind: 'spell'; spell: string; area: boolean; by: 'module' | 'player' } | { kind: 'melee' };

/** A command to send, and the action the server repeats once it has gone. */
export interface Proposal {
  command: string;
  action: Action;
  reason: string;
  /** The decision the command carries out (todo 119). */
  decision: DecisionKind;
  /** Sent right behind this one, in the same round: the room spell after its precast. */
  then?: Proposal;
}

/** The `break` that stops the room spell, and whether it still has something to stop at its send. */
export interface AreaBreak extends Pick<Proposal, 'command' | 'reason'> {
  stillWanted: (state: CharacterState) => boolean;
}

/** The monster a spell is chosen for: the fight's target, or the one about to be opened on. */
export interface SpellTarget {
  name: string;
  entity: MobEntity | null;
  /**
   * Hit points believed left: what the fight has left of it (`healthLeft`),
   * else the realm's figure for one not yet hit; null unknown.
   */
  remaining: number | null;
}

/** What this unit says and asks for; `AutoCombatEvents` carries both. */
export interface AttackSpellEvents {
  notice?: NoticeSink;
  /** The spellbook has never been read and *Auto Choose Best Spell* needs it. */
  needBook?(): void;
  /** The message record of the caster's line as `spell`'s cast begins (`SpellLore.castStartOf`). */
  castStartOf?(spell: string): number | null;
}

/** What *Auto Choose Best Spell* says about its pick or its refusal is under its own settings. */
const AUTO_CHOOSE: DecisionKind = 'auto-choose-spell';

/** A spell worth casting, by the name its casts are counted under, and the word that casts it. */
interface Wanted {
  spell: string;
  area: boolean;
  word: string;
  /** Which path in `wanted` chose it. */
  decision: DecisionKind;
  /** The room spell behind a precast, which costs the round nothing (`precastFirst`). */
  then?: Wanted;
}

export class AttackSpells {
  /**
   * What the server repeats each round, as far as the commands sent say: set
   * when an attack or a cast leaves (`sent`, `typed`), kept through the
   * `*Combat Off*` / `*Combat Engaged*` pair that answers one, and forgotten
   * when a fight ends any other way. Null is unknown, which changes nothing
   * to melee: a round never spends a command undoing what nobody asked for.
   */
  private repeating: Action | null = null;
  /**
   * The spell this module last cast, until an engagement answers it. A
   * confirmation or a fizzle first is an instant spell: it is invoked at once
   * and engages nothing (`Player.cs:6044-6049`), where a combat spell prints
   * `*Combat Engaged*` and rolls only in the rounds after (`DoMagicRound`).
   *
   * `afterOff`: cast while the server was repeating a spell, whose own repeats
   * go on arriving until the cast is read. Every cast into a fight is answered
   * `*Combat Off*` first (`BreakCombat(true)` before either path,
   * `Player.cs:6083`), so only what follows that Off is the cast's answer; a
   * confirmation ahead of it is a repeat, and read as one marked the spell
   * instant for the connection (818, on 816's review).
   */
  private awaiting: { spell: string; afterOff: boolean } | null = null;
  /**
   * Spells known to be instant, by every spelling, for this connection. The
   * realm's table cannot say (no `Spell Type` in any of the three `.mdb`s), so
   * the wire does: such a spell never opens a fight and is cast each round.
   * What the wire taught is the realm's (`realmLore`, todo 820); this is
   * what the connection has learned or read back, and said.
   */
  private readonly instant = new Set<string>();
  /** Spells the server has said have no effect on the book's monster, by `keyOf`. */
  private readonly ineffective = new Set<string>();
  /** Spell and monster pairs already said to be ruled out before a cast, for this connection. */
  private readonly saidNoEffect = new Set<string>();
  /** Confirmed casts against the book's monster, by `keyOf` — the caps. */
  private readonly casts = new Map<string, number>();
  /**
   * Confirmed casts of a room spell this visit, by `keyOf`. AE Casts Per Fight
   * is the room's, so neither a kill's `*Combat Off*` nor the next monster
   * clears it: five crabs, which one earthquake left standing, drew a second
   * earthquake after the first kill (issue 37).
   */
  private readonly roomCasts = new Map<string, number>();
  /** The character's spellbook as of the last state handed in: what `keyOf` resolves against. */
  private book: CharacterState['spellbook'] = null;
  /**
   * The monster the counts and refusals are about, by key. A new one opens the
   * book again (MegaMUD's `ClearOnceEngaged`); the target going null between
   * the two halves of a re-engagement does not.
   */
  private bookFor: string | null = null;
  /** The derived spell last said, so the choice is announced on change only. */
  private saidChoice: string | null = null;
  /** The derivation's last refusal said, once per kind. */
  private saidChoiceRefusal: SpellChoiceRefusal | null = null;
  private rules: readonly MobRule[] = [];
  /** Whether the drain spells stand in while hurt, and which: asked, never decided here. */
  private readonly drain: DrainWhenHurt;
  /** Whether the swing finishes the monster this round, so the spell is held (todo 54). */
  private readonly hold: SpellHold;
  /** Which room spell, and the debuff ahead of it: asked, never decided here. */
  private readonly room: RoomSpells;
  /** Whether this room is still owed the spell cast before the room spell: asked, never decided here. */
  private readonly precast: RoomPrecast;
  /**
   * When this module's room spell was owed its engagement: queued behind its
   * precast or sent. The engagement settles it; `answerWithin` bounds it.
   */
  private roomOwedAt: number | null = null;
  /** The precast `precastFirst` last chose, counted by `RoomPrecast` once it is sent. */
  private precastChosen: { spell: string; room: string; arrival: number } | null = null;
  /** The casts, the player's and this module's, a sentence naming no spell may answer (todo 131). */
  private readonly inFlight: CastsInFlight;
  /** The casts of a spell whose landing names no caster, counted after this character's start line (857). */
  private readonly unnamed = new UnnamedCasts();
  /** Spells whose landing lines have been counted with no caster named, said once a connection. */
  private readonly saidUnnamed = new Set<string>();

  constructor(
    private spells: SpellsConfig,
    private readonly events: AttackSpellEvents,
    private readonly realmSpell: (name: string) => WorldSpell | null,
    private readonly realmClass: () => FightingClass,
    /** What this realm's wire taught before, kept past the connection: instant spells, and what each has no effect on. */
    private readonly realmLore: AttackSpellLore = NO_ATTACK_SPELL_LORE,
    realmSpellById: (id: number) => WorldSpell | null = () => null,
    /** How long a cast waits for its answer (`AutoCombat.engageCooldown`); omitted, for good. */
    private readonly answerWithin: () => number = () => Number.POSITIVE_INFINITY,
    /** The monsters the attack choice would take on here (`AutoCombat.takenOn`), counted in the room spell's crowd. */
    private readonly takenOn: (state: CharacterState) => readonly RoomOccupant[] = () => []
  ) {
    this.inFlight = new CastsInFlight(
      (spell) => spellingsOf(spell, this.book, realmSpell),
      answerWithin
    );
    this.drain = new DrainWhenHurt(
      spells,
      (message, decision) => events.notice?.(message, decision),
      realmSpell,
      realmSpellById
    );
    this.hold = new SpellHold(
      (message, decision) => events.notice?.(message, decision),
      realmClass
    );
    this.room = new RoomSpells(
      spells,
      (...said) => events.notice?.(...said),
      realmSpell,
      realmClass
    );
    this.precast = new RoomPrecast(
      spells,
      (message, decision) => events.notice?.(message, decision),
      realmSpell
    );
  }

  configure(spells: SpellsConfig | undefined, rules: readonly MobRule[]): void {
    if (spells) {
      this.spells = spells;
      this.drain.configure(spells);
      this.room.configure(spells);
      this.precast.configure(spells);
    }
    this.rules = rules;
  }

  /** A new connection. */
  reset(): void {
    this.fightEnded();
    this.roomCasts.clear();
    this.inFlight.clear();
    this.instant.clear();
    this.saidNoEffect.clear();
    this.saidUnnamed.clear();
    this.drain.reset();
    this.room.reset();
    this.precast.reset();
    this.roomOwedAt = null;
    this.precastChosen = null;
    this.saidChoice = null;
    this.saidChoiceRefusal = null;
  }

  /** The fight ended some way other than an attack's own re-engagement. */
  fightEnded(): void {
    this.repeating = null;
    this.awaiting = null;
    this.hold.fightEnded();
    this.closeBook();
    this.unnamed.clear();
    this.room.fightEnded();
  }

  /** The casts counted and the spells refused are about a fight that is over. */
  private closeBook(): void {
    this.bookFor = null;
    this.ineffective.clear();
    this.casts.clear();
  }

  /**
   * The room, as each state has it. The book is one fight's, and a fight that
   * never engaged prints no `*Combat Off*` to end it: a mana storm cast at
   * bats already dead was answered `Your spell has no effect in this room!`,
   * and eleven minutes later the next pack, opened on a bat of the same name,
   * got a sunbolt each (Cretin, OCI, 2026-12-12 04:05 and 04:16). Another
   * room, or this one with no monster and no fight, is no longer that fight.
   */
  roomSeen(was: CharacterState | null, state: CharacterState): void {
    const moved = was !== null && !sameVisit(was.room, state.room);
    const empty = !state.inCombat && countMobs(state.room.occupants) === 0;
    if (!moved && !empty) return;
    this.closeBook();
    this.roomCasts.clear();
  }

  /**
   * The fight before the attack or cast still unanswered ended: its book goes,
   * and what was sent after it stays. A kill's `*Combat Off*` lands between
   * the next monster's cast and its echo; forgotten there, the cast was sent
   * again and the server's own repeat read as its answer, which marked
   * `turn undead` instant (rayzor, paramud, 2026-10-14).
   */
  earlierFightEnded(): void {
    const { repeating, awaiting } = this;
    this.fightEnded();
    this.repeating = repeating;
    this.awaiting = awaiting;
  }

  /** The fight's target, as each state has it. A new monster opens the book again. */
  onTarget(target: string | null): void {
    if (target === null || mobKey(target) === this.bookFor) return;
    this.bookFor = mobKey(target);
    this.ineffective.clear();
    this.casts.clear();
  }

  /** Whether the round tick has anything of this unit's to decide. */
  get ticks(): boolean {
    return (
      this.spells.autoChoose ||
      this.spells.attack.trim().length > 0 ||
      this.spells.areaAttack.trim().length > 0 ||
      this.drain.armed ||
      this.rules.some((row) => isBanded(row) && row.cast !== undefined) ||
      this.repeating?.kind === 'spell'
    );
  }

  /**
   * Whether the spell the server repeats is one the player typed, or a cast
   * of theirs is still owed its answer: theirs to change, and a cast of this
   * module's sent behind it would leave the answer to either.
   */
  get playerCasting(): boolean {
    return (
      (this.repeating?.kind === 'spell' && this.repeating.by === 'player') ||
      this.playerCastOwed !== null
    );
  }

  /** Whether the server repeats an area spell: a named re-attack would put a single one in its place. */
  get repeatsArea(): boolean {
    return this.repeating?.kind === 'spell' && this.repeating.area;
  }

  /** Whether the server repeats a spell as this character's attack, in place of its swings. */
  get repeatsSpell(): boolean {
    return this.repeated !== null;
  }

  /** The first monster the repeating room spell is cast for (`roomCrowd`), or null. */
  roomAim(state: CharacterState): string | null {
    if (!this.repeatsArea) return null;
    return roomCrowd(state, this.rules, this.takenOn(state))[0]?.name ?? null;
  }

  /**
   * Whether this module's room spell has the fight: the server repeating it
   * in a fight, or a cast of it owed its answer, queued behind its precast
   * or sent (`owedBehind`), as between the precast's `*Combat Off*` and the
   * room spell's `*Combat Engaged*`. The wait bounds a cast refused unread
   * or dropped from the queue, as it bounds an attack.
   */
  holdsTheRoom(state: CharacterState): boolean {
    const cast = this.repeated;
    if (state.inCombat && cast !== null && cast.area && cast.by === 'module') return true;
    return this.roomOwedAt !== null && Date.now() - this.roomOwedAt < this.answerWithin();
  }

  /** The room spell queued behind its precast: owed its engagement from the moment the precast leaves. */
  owedBehind(action: Action): void {
    if (action.kind === 'spell' && action.area) this.roomOwedAt = Date.now();
  }

  /** The spell of a cast the player typed and the server has not answered, or null. */
  get playerCastOwed(): string | null {
    return this.inFlight.playerCast(Date.now());
  }

  /** What an attack or a cast this module proposed does once it has gone. */
  sent(action: Action): void {
    this.room.sent(action.kind === 'spell' ? action.spell : '');
    const chosen = this.precastChosen;
    if (chosen !== null && action.kind === 'spell' && action.spell === chosen.spell) {
      this.precastChosen = null;
      this.precast.sent(chosen.arrival, chosen.spell, chosen.room);
    } else this.owedBehind(action);
    if (action.kind === 'spell')
      this.inFlight.sent({ spell: action.spell, area: action.area, by: 'module' }, Date.now());
    this.awaiting =
      action.kind === 'spell'
        ? { spell: action.spell, afterOff: this.repeating?.kind === 'spell' }
        : null;
    this.repeating = action;
  }

  /**
   * The player committed a command: a cast at anything, the monster listed
   * or not, is on its way to the server (`typedCast`). Only the wait for its
   * answer reads it; the engagement is `typed`'s, at a listed monster.
   */
  castTyped(command: string, state: CharacterState): void {
    const word = typedCast(command, state.spellbook, this.realmSpell);
    if (word !== null) this.inFlight.sent({ spell: word, area: false, by: 'player' }, Date.now());
  }

  /**
   * The player's own attack (`attackAim` said it is one): what the server
   * repeats is theirs now — that spell, by the word typed, which this module
   * then leaves alone, or the melee round.
   */
  typed(command: string, state: CharacterState): void {
    const cast = castAimedAt(command, state.spellbook, this.realmSpell);
    this.awaiting = null;
    this.repeating =
      cast === null
        ? { kind: 'melee' }
        : { kind: 'spell', spell: cast.word, area: false, by: 'player' };
  }

  /**
   * The spell to open a fight on `target` with, in place of the attack verb,
   * or null. A crowded room opens on the precast and the room spell, as a
   * round would (Cretin's sunbolt at four bats cost a round, OCI,
   * 2026-11-30); the bare cast binds no target, so the fight goes on with
   * what is swinging (`holdsTheRoom`, `roundChange`). A fresh fight never
   * opens on an instant single-target spell, which engages nothing; a fight a
   * cast broke (`resumed`, hitting back) is no fresh fight. `swing` is the
   * verb the round would swing, empty where no swing lands (`SpellHold`).
   */
  opening(
    state: CharacterState,
    target: SpellTarget,
    why: string,
    swing: string,
    resumed = false
  ): Proposal | null {
    const wanted = this.wanted(state, target, !resumed, swing);
    if (wanted === null) return null;
    return this.proposal(
      wanted,
      target,
      t('automation.combat.reason', { why }),
      resumed ? wanted.decision : 'spell-opener'
    );
  }

  /** `wanted` as the command that casts it: bare at the room or at `target`, and what goes behind it. */
  private proposal(
    wanted: Wanted,
    target: SpellTarget,
    reason: string,
    decision: DecisionKind
  ): Proposal {
    const then = wanted.then;
    return {
      command: wanted.area ? wanted.word : `${wanted.word} ${target.name}`,
      action: { kind: 'spell', spell: wanted.spell, area: wanted.area, by: 'module' },
      reason,
      decision,
      ...(then === undefined
        ? {}
        : {
            then: this.proposal(
              then,
              target,
              t('automation.combat.reasonRoundAreaSpell'),
              then.decision
            )
          })
    };
  }

  /**
   * The one command this round owes, or null: a spell the server is not
   * already repeating, or `melee` once the spell it is repeating is spent,
   * refused, capped or past what the pool pays for (`DoMagicRound` then
   * casts nothing and the character stands in the fight doing nothing). An
   * instant spell repeats nothing, so it is cast each round it is wanted; and
   * a spell the player cast is theirs, left alone either way. `swing` is
   * `melee` where it lands and empty where it does not (`SpellHold`).
   */
  change(
    state: CharacterState,
    target: SpellTarget,
    melee: string,
    swing: string
  ): Proposal | null {
    if (this.playerCasting) return null;
    const repeating = this.repeating;
    const book = state.spellbook;
    const wanted = this.wanted(state, target, false, swing);
    if (wanted !== null) {
      const instant = this.isInstant(wanted.spell, book);
      if (
        !instant &&
        repeating?.kind === 'spell' &&
        sameSpell(repeating.spell, wanted.spell, book, this.realmSpell)
      )
        return null;
      return this.proposal(
        wanted,
        target,
        wanted.area
          ? t('automation.combat.reasonRoundAreaSpell')
          : t('automation.combat.reasonRoundSpell'),
        wanted.decision
      );
    }
    if (repeating?.kind !== 'spell' || melee.length === 0) return null;
    return {
      command: `${melee} ${target.name}`,
      action: { kind: 'melee' },
      reason: t('automation.combat.reasonRoundMelee', { spell: repeating.spell, verb: melee }),
      decision: 'round-change'
    };
  }

  /**
   * `break` for the area spell this module cast, or null, with what is asked
   * again at the send. On a MajorMUD realm, once it has just emptied the room:
   * the server there goes on casting it with nothing to land on, and MegaMUD
   * breaks it for stock realms only ("When an area spell finishes a mob, the
   * client now sends break"). GreaterMUD stops the spell itself
   * (`DoMagicRound`, `BreakCombat(true)`, `Player.cs:6391`). No capture of a
   * stock realm shows it (todo 828). On any realm, once a move has carried it
   * into a room whose monsters are none it is cast for (`carriedAway`).
   * Once, because the break's send ends what the server repeats.
   */
  breakArea(was: CharacterState, state: CharacterState): AreaBreak | null {
    const cast = this.repeated;
    if (cast === null) return null;
    if (!sameVisit(was.room, state.room)) {
      return this.carriedAway(state)
        ? {
            command: BREAK,
            reason: t('automation.combat.reasonBreakCarried', { spell: cast.spell }),
            stillWanted: (now) => this.carriedAway(now)
          }
        : null;
    }
    if (countMobs(was.room.occupants) === 0 || !this.breakWanted(state)) return null;
    return {
      command: BREAK,
      reason: t('automation.combat.reasonBreakEmptyRoom', { spell: cast.spell }),
      stillWanted: (now) => this.breakWanted(now)
    };
  }

  /**
   * Whether this module's area spell repeats into a room that lists monsters,
   * none of them in its crowd (`roomCrowd`). A move ends no repeating spell:
   * the server casts it at the next room's monsters on the next round
   * (GreaterMUD's `EnteringRoom` breaks nothing, `Player.cs:842`). Alanon's
   * earthquake failed at the Entrance, followed the leader south, and landed
   * on an aged titan set to never attack (issue 38, Silvermere, 2027-01-02).
   * A room listed empty is left as before.
   */
  private carriedAway(state: CharacterState): boolean {
    const cast = this.repeated;
    return (
      cast !== null &&
      cast.area &&
      cast.by === 'module' &&
      countMobs(state.room.occupants) > 0 &&
      roomCrowd(state, this.rules, this.takenOn(state)).length === 0
    );
  }

  /**
   * Whether a `break` still has something to stop: this module's area spell
   * repeating on a MajorMUD realm, into a room with no monster listed. Asked
   * again at the send, since one may walk in while it waits.
   */
  breakWanted(state: CharacterState): boolean {
    const cast = this.repeated;
    return (
      cast !== null &&
      cast.area &&
      cast.by === 'module' &&
      this.realmClass().family === 'majormud' &&
      countMobs(state.room.occupants) === 0
    );
  }

  /** A line was classified: an engagement, a cast confirmed or fizzled, or refused as having no effect. */
  heard(block: Block, state: CharacterState | null): void {
    const book = state?.spellbook ?? null;
    this.book = book;
    if (state !== null) this.precast.observe(state);
    if (block.type === 'combat-status' && block.groups['status'] === 'Engaged') {
      this.roomOwedAt = null;
      this.noteEngaged(book);
    } else if (
      block.type === 'combat-status' &&
      block.groups['status'] === 'Off' &&
      this.awaiting?.afterOff === true
    )
      this.awaiting = { ...this.awaiting, afterOff: false };
    else if (block.type === 'spell-ineffective')
      this.noteIneffective(block.groups['target'] ?? null);
    else if (block.type === 'spell-failed') this.noteFizzle(block.groups['spell'] ?? '', book);
    else if (block.type === 'spell-cast') this.noteCast(block, state);
    else if (block.type === 'user-hits') this.noteHit(block, book);
    if (this.unnamed.heard(block, this.unnamedSpell(book))) this.countUnnamed();
    this.inFlight.heard(block);
  }

  /**
   * The spell the server repeats, as its unnamed landing lines identify it.
   * An area spell shows its caster one landing a cast, naming no monster
   * (`shouldShowAreaCastMessageOnce`, `Spell.cs:1323`; `An earthquake rocks
   * the room for 175 damage!`, issue 37), so its casts count here too.
   */
  private unnamedSpell(book: CharacterState['spellbook']): UnnamedSpell | null {
    const cast = this.repeated;
    if (cast === null) return null;
    const row = resolveSpell(cast.spell, book, this.realmSpell).realm;
    const key = this.keyOf(cast.spell);
    return {
      key,
      ids: row === null ? [] : [row.id],
      castStart: this.events.castStartOf?.(key) ?? null
    };
  }

  /**
   * One cast counted off a landing that names nobody. Another player casting
   * the same spell in the room in the same round prints the same words, so
   * the count may include theirs, which is said once a connection (the user,
   * 2026-10-18).
   */
  private countUnnamed(): void {
    const cast = this.repeated;
    if (cast === null) return;
    this.count(cast.spell, cast.area);
    const key = this.keyOf(cast.spell);
    if (this.saidUnnamed.has(key)) return;
    this.saidUnnamed.add(key);
    const said = cast.area
      ? t('automation.combat.roomSpellCountedUnnamed', { spell: key })
      : t('automation.combat.spellCountedUnnamed', { spell: key });
    this.events.notice?.(said, 'attack-spell');
  }

  /**
   * A fizzle before any engagement is the roll an instant spell makes at the
   * cast (a combat spell rolls only in the rounds after it): it says the
   * spell is instant, and is no cast. Not while the player's cast of the
   * same spell is owed an answer: the fizzle may be theirs, and a combat
   * spell held instant for the realm would be recast every round.
   */
  private noteFizzle(said: string, book: CharacterState['spellbook']): void {
    const awaiting = this.awaiting;
    if (awaiting === null || this.inFlight.playerOwes(said, Date.now())) return;
    if (!this.noteInstant(said, book)) return;
    const key = this.keyOf(awaiting.spell);
    const casts = (this.casts.get(key) ?? 1) - 1;
    if (casts > 0) this.casts.set(key, casts);
    else this.casts.delete(key);
  }

  /**
   * One key per spell, however it was written — `hr` typed and `harm`
   * configured are one spell: its name (`nameOf`), else as written.
   */
  private keyOf(spell: string): string {
    return this.nameOf(spell, this.book) ?? spell.trim();
  }

  /**
   * A spell's name, which the books and what the realm taught are kept under:
   * the listing's, which is the wire's own word on this character's spells,
   * else the realm row's where the row matched the whole name, else null. A
   * short word the realm's rows share (`word`: exalted, tainted, balanced) is
   * answered with the first row and no word of the ambiguity, and a lesson
   * filed under that guess would be every character's on the realm.
   */
  private nameOf(spell: string, book: CharacterState['spellbook']): string | null {
    const found = resolveSpell(spell, book, this.realmSpell);
    if (found.known !== null) return found.known.name;
    const row = found.realm;
    return row !== null && spellKey(row.name) === spellKey(spell) ? row.name : null;
  }

  /**
   * Whether the spell is instant: learned this connection, or read back from
   * what the realm taught an earlier one — said once when it is, since it is
   * why the fight opens with the attack verb instead.
   */
  private isInstant(spell: string, book: CharacterState['spellbook']): boolean {
    const spellings = spellingsOf(spell, book, this.realmSpell);
    if (spellings.some((name) => this.instant.has(name))) return true;
    const name = this.nameOf(spell, book);
    if (name === null || !this.realmLore.isInstantSpell(name)) return false;
    for (const spelling of spellings) this.instant.add(spelling);
    this.events.notice?.(t('automation.combat.spellInstantRemembered', { spell }));
    return true;
  }

  /**
   * The awaited cast answered by `*Combat Engaged*`: a combat spell, whatever
   * was held. A spell held instant that engages was misread (on this
   * connection or an earlier one), and a lesson kept for the realm would
   * otherwise recast it every round, breaking the fight each time, for good.
   * Forgotten, and said.
   */
  private noteEngaged(book: CharacterState['spellbook']): void {
    const awaiting = this.awaiting;
    this.awaiting = null;
    if (awaiting === null || awaiting.afterOff) return;
    const spellings = spellingsOf(awaiting.spell, book, this.realmSpell);
    if (!spellings.some((spelling) => this.instant.has(spelling))) return;
    for (const spelling of spellings) this.instant.delete(spelling);
    const name = this.nameOf(awaiting.spell, book);
    if (name !== null) this.realmLore.forgetInstantSpell(name);
    this.events.notice?.(t('automation.combat.spellNotInstant', { spell: awaiting.spell }));
  }

  /**
   * The awaited cast answered by its own confirmation or fizzle before any
   * engagement: an instant spell, which the server repeats nothing of. A
   * confirmation is one of the cap's casts. Said once, since it changes what
   * opens, and kept for the realm, so the next connection does not pay the
   * opening again. Whether the sentence was the awaited cast's.
   */
  private noteInstant(said: string, book: CharacterState['spellbook']): boolean {
    const awaiting = this.awaiting;
    const name = said.trim().toLowerCase();
    if (awaiting === null || awaiting.afterOff || name.length === 0) return false;
    const spellings = spellingsOf(awaiting.spell, book, this.realmSpell);
    if (!spellings.includes(name)) return false;
    this.awaiting = null;
    this.repeating = null;
    this.count(awaiting.spell);
    if (this.isInstant(awaiting.spell, book)) return true;
    for (const spelling of spellings) this.instant.add(spelling);
    const kept = this.nameOf(awaiting.spell, book);
    if (kept === null) {
      this.events.notice?.(t('automation.combat.spellInstantUnkept', { spell: awaiting.spell }));
      return true;
    }
    this.realmLore.observeInstantSpell(kept, Date.now());
    this.events.notice?.(t('automation.combat.spellInstant', { spell: awaiting.spell }));
    return true;
  }

  /**
   * The spell to fight `target` with now, or null for the melee round.
   *
   * The monster's own row first — the player named the spell for this one —
   * then the room spell when the fight is crowded enough, then the derived or
   * typed spell. Each is passed over once refused on this monster, capped, under
   * its mana floor (the row's own where it states one) or beyond the pool,
   * and a row's spell spent is not cast again by the path behind it. A
   * single-target spell is held back for a round of `swing`
   * where `SpellHold` says so (todo 54); a drain and the room spell are not,
   * since one mends the character and the other is for the rest.
   */
  private wanted(
    state: CharacterState,
    target: SpellTarget,
    opening: boolean,
    swing: string
  ): Wanted | null {
    this.book = state.spellbook;
    // The refusals are about the monster cast at, the one about to be opened on included.
    this.onTarget(target.name);
    const { mana, manaMax } = state.vitals;
    const fraction = mana !== null && manaMax !== null && manaMax > 0 ? mana / manaMax : null;
    const above = (floor: number): boolean => floor <= 0 || fraction === null || fraction >= floor;

    /*
     * Hurt: the room's drain, then the single-target one, ahead of the
     * monster's row, since the row is a preference about the monster and this
     * is the character's own health. A drain spent or refused here falls
     * through to the ordinary choice.
     */
    const drain = this.drain.standIn(state);
    if (drain !== null) {
      const room = this.roomSpell(
        state,
        target,
        drain.area,
        opening,
        above,
        false,
        'drain-standin'
      );
      if (room !== null) return room;
      if (above(this.spells.minMana)) {
        const single = drain.choose
          ? this.chosenSpell(
              state,
              target,
              () => false,
              (spell) => this.drain.choosable(spell)
            )
          : drain.single;
        if (
          single !== null &&
          single.length > 0 &&
          this.usable(single, this.spells.attackCasts) &&
          !this.ruledOut(single, target)
        ) {
          const cast = this.payable(state, single, false, opening, 'drain-standin');
          if (cast !== null) return cast;
        }
      }
    }

    const held = this.hold.of(state, target, swing);
    const row = mobRuleFor(
      this.rules,
      target.entity === null ? target.name : { name: target.name, mob: target.entity }
    );
    const own: MobCast | undefined = row !== undefined && isBanded(row) ? row.cast : undefined;
    const aboveUsual = above(this.spells.minMana);
    // The row's own floor stands in for the character's, for its spell alone (issue 34).
    const aboveOwn = own?.minMana === undefined ? aboveUsual : above(own.minMana);
    const spent =
      own !== undefined &&
      (!this.usable(own.spell, own.times) || (own.minMana !== undefined && !aboveOwn));
    const ownDue = own !== undefined && !spent && aboveOwn;
    if (ownDue && held === null && !this.ruledOut(own.spell, target)) {
      const cast = this.payable(state, own.spell, false, opening, 'attack-spell');
      if (cast !== null) return cast;
    }
    const passedOver = (spell: string): boolean =>
      spent && own !== undefined && mobKey(spell) === mobKey(own.spell);

    /*
     * The room spell, when the fight is crowded enough to earn it — MegaMUD's
     * MultAttack. Its own mana floor, never below the single-target one; never
     * while a monster the realm is sure is good stands here, since a room
     * spell hits it too and the ten evil points are spent unasked; and the
     * crowd is what this fight takes on or would join it (`roomCrowd`), never
     * `countMobs`, which counts a shopkeeper and a guard dog alike.
     */
    const room = this.roomSpell(
      state,
      target,
      this.spells.areaAttack.trim(),
      opening,
      above,
      true,
      'room-spell'
    );
    if (room !== null) return room;

    if (held !== null) {
      // Said only where a spell would have gone: the row's, the chosen or the typed one.
      const wouldCast =
        ownDue || (aboveUsual && (this.spells.autoChoose || this.spells.attack.trim().length > 0));
      if (wouldCast) this.hold.say(held, target, swing);
      return null;
    }
    if (!aboveUsual) return null;
    /*
     * *Auto Choose Best Spell*: the round spell is derived, not typed (todo 09).
     * Its pick stands in for `attack`, so `attackMinMana` is its floor as
     * `attackCasts` is its cap; below it the chain's fallback takes over. Yang
     * cast godstrike down to 20 of 221 mana with the floor at 0.9, and had
     * nothing left to heal with when the sorceresses came (2027-01-02).
     */
    if (this.spells.autoChoose && above(this.spells.attackMinMana)) {
      const chosen = this.chosenSpell(state, target, passedOver);
      return chosen === null
        ? null
        : this.payable(state, chosen, false, opening, 'auto-choose-spell');
    }
    /*
     * The chain: the first spell that is not capped, refused on this target
     * (MegaMUD's `FailoverSpellAttacks`), under its own mana floor or beyond
     * the pool is cast, so the fallback stands in once `attack` is spent for
     * any of those reasons. With none left the melee round carries the
     * fight; the fallback is never cast *first* (`attackChain`).
     */
    for (const step of attackChain(this.spells)) {
      const spell = step.spell.trim();
      if (!this.usable(spell, step.casts) || !above(step.minMana)) continue;
      if (passedOver(spell) || this.ruledOut(spell, target)) continue;
      const cast = this.payable(state, spell, false, opening, 'attack-spell');
      if (cast !== null) return cast;
    }
    return null;
  }

  /**
   * `area` cast bare at the room, where the fight is crowded enough to earn it
   * (see `wanted`), or null. `ranked`: the book's room spells follow it by
   * damage per mana, the first the caps, refusals and pool allow taking over
   * (`RoomSpells.candidates`), with `areaPrecast` cast ahead of it once a
   * room (`RoomPrecast`), then a debuff once a fight where it pays
   * (`RoomSpells.debuffFirst`).
   */
  private roomSpell(
    state: CharacterState,
    target: SpellTarget,
    area: string,
    opening: boolean,
    above: (floor: number) => boolean,
    ranked: boolean,
    decision: DecisionKind
  ): Wanted | null {
    // With `areaAttack` blank, Auto Choose Best Spell still picks the book's best room spell.
    if (area.length === 0 && !(ranked && this.spells.autoChoose)) return null;
    const costly = state.room.occupants.some(
      (who) => who.kind === 'mob' && who.costly === 'always'
    );
    const crowd = roomCrowd(state, this.rules, this.takenOn(state));
    const floor = Math.max(this.spells.areaMinMana, this.spells.minMana);
    const counted = Math.max(crowd.length, state.combat.attackers.length);
    if (costly || counted < this.spells.areaMinMobs || !above(floor)) return null;
    const candidates = ranked
      ? this.room.candidates(state, area, crowd, target)
      : area.length > 0
        ? [area]
        : [];
    for (const spell of candidates) {
      if (!this.usable(spell, this.spells.areaCasts, this.roomCasts)) continue;
      const cast = this.payable(state, spell, true, opening, decision);
      if (cast === null) continue;
      if (!ranked) return cast;
      // The precast engages nothing, but the room spell right behind it does, so it may open.
      const before = this.precastFirst(state, spell);
      if (before !== null) return { ...before, then: cast };
      this.room.tookOver(state, candidates[0]!, spell);
      const debuff = this.room.debuffFirst(
        state,
        spell,
        crowd,
        target,
        // `usable` holds this fight's refusals; the realm's are `chooseDebuff`'s (`spellReaches`).
        (name) =>
          this.usable(name, 0) &&
          this.payable(state, name, false, opening, 'room-debuff-first') !== null
      );
      const first =
        debuff === null
          ? null
          : this.payable(state, debuff.spell.name, debuff.area, opening, 'room-debuff-first');
      return first ?? cast;
    }
    return null;
  }

  /**
   * `spells.areaPrecast`, while this room is still owed it and `room` is about
   * to be cast, or null: cast each round until the server confirms one
   * (`RoomPrecast`), and passed over once refused this fight, beyond the pool
   * or asked for too many rounds with none confirmed. It is off the round
   * (flash costs no energy), so the room spell goes right behind it
   * (`Wanted.then`): Cretin's flash at ten bats was followed by a sunbolt
   * hit back, and the fireball waited a round (OCI, 2026-11-30).
   */
  private precastFirst(state: CharacterState, room: string): Wanted | null {
    const owed = this.precast.owed(state);
    if (owed === null || !this.usable(owed.spell, 0)) return null;
    const cast = this.payable(state, owed.spell, owed.area, false, 'room-precast');
    if (cast === null || this.precast.spent(state, owed.spell)) return null;
    // Counted at the send (`sent`), since `opening` is also asked only to know whether a spell opens.
    this.precastChosen = { spell: owed.spell, room, arrival: state.room.arrival };
    return cast;
  }

  /**
   * Whether `spell` is ruled out on `target`: refused on it this fight, or
   * one the world database (`spellReaches`) or the server on an earlier
   * fight says has no effect on it, which this records for the fight and
   * says once per monster for the connection, since the server would answer
   * it so and break the fight (`BreakCombat(false)`).
   */
  private ruledOut(spell: string, target: SpellTarget): boolean {
    if (this.ineffective.has(this.keyOf(spell))) return true;
    const known = this.knownNoEffect(spell, target);
    if (known === null) return false;
    this.ineffective.add(this.keyOf(spell));
    const pair = `${this.keyOf(spell)}\u0000${mobKey(spellTargetRow(target))}`;
    if (this.saidNoEffect.has(pair)) return true;
    this.saidNoEffect.add(pair);
    this.events.notice?.(
      known === 'world'
        ? t('automation.combat.spellNoEffectKnown', { spell, target: target.name })
        : t('automation.combat.spellNoEffectHeard', { spell, target: target.name }),
      'attack-spell'
    );
    return true;
  }

  /** Who says `spell` has no effect on `target` before it is cast: the world database, the realm's wire, or nobody. */
  private knownNoEffect(spell: string, target: SpellTarget): 'world' | 'heard' | null {
    const row = resolveSpell(spell, this.book, this.realmSpell).realm;
    if (row !== null && spellReaches(row, target.entity?.nature) === false) return 'world';
    const name = this.nameOf(spell, this.book);
    return name !== null && this.realmLore.hasNoEffect(name, target.name) ? 'heard' : null;
  }

  /** Neither refused on this monster nor past `cap` confirmed casts (0 is no cap). */
  private usable(spell: string, cap: number, counted = this.casts): boolean {
    const key = this.keyOf(spell);
    if (this.ineffective.has(key)) return false;
    return cap <= 0 || (counted.get(key) ?? 0) < cap;
  }

  /**
   * The spell, where the pool can pay for it — the realm's arithmetic, where
   * `minMana` is the player's policy. A spell costing two on a character
   * holding one is answered out loud in the room; unknown never refuses.
   */
  private payable(
    state: CharacterState,
    spell: string,
    area: boolean,
    opening: boolean,
    decision: DecisionKind
  ): Wanted | null {
    // An instant spell engages nothing, so it opens no fight (`noteInstant`).
    if (opening && this.isInstant(spell, state.spellbook)) return null;
    const found = resolveSpell(spell, state.spellbook, this.realmSpell);
    if (!canPayFor(state, spellCost(found))) return null;
    return { spell, area, word: found.word, decision };
  }

  /**
   * The best attack spell for this target, now, from the book the client has
   * read and the realm's own figures — `chooseAttackSpell`. The spells the
   * server has said have no effect on this monster, this fight or before on
   * the realm, and the ones capped this fight are left out, which is how the
   * fallback derives itself; so is a row's spell once spent. A choice that
   * changes is said; a refusal is said once per kind, and an unread book is
   * asked for. `only` narrows the book (the
   * drains); finding nothing there is not said, since the ordinary choice is
   * asked next.
   */
  private chosenSpell(
    state: CharacterState,
    target: SpellTarget,
    passedOver: (spell: string) => boolean,
    only?: (spell: string) => boolean
  ): string | null {
    const { combat, magery, crits, rounds, family } = this.realmClass();
    const excluded = new Set<string>();
    const noEffect = new Set<string>(this.ineffective);
    if (this.spells.attackCasts > 0) {
      for (const [spell, count] of this.casts) {
        if (count >= this.spells.attackCasts) excluded.add(spell);
      }
    }
    for (const spell of state.spellbook ?? []) {
      if (passedOver(spell.name) || (spell.short !== null && passedOver(spell.short))) {
        excluded.add(spell.name);
      }
    }
    const noEffectOn: NoEffectOn = (spell, monster) => this.realmLore.hasNoEffect(spell, monster);
    const kept = keptNoEffect(state.spellbook ?? [], target.name, noEffectOn);
    for (const name of kept) noEffect.add(name);
    const book =
      only === undefined ? state.spellbook : (state.spellbook?.filter((s) => only(s.name)) ?? null);
    const choice = chooseAttackSpell(
      book === null
        ? { book: null }
        : {
            ...killCasting(
              state,
              book,
              this.realmSpell,
              prowessSheetOf(state, { combat, magery, crits, rounds }),
              family,
              noEffectOn,
              this.spells.killConfidence
            ),
            target: spellTargetOf(target.entity, target.remaining),
            excluded,
            noEffect
          }
    );
    if (choice.chosen === null) {
      if (only === undefined) this.sayChoiceRefusal(choice.refusal);
      return null;
    }
    // The drain's own notice names the switch; saying the pick too would
    // flip the announced spell each round a drain goes unpaid.
    if (only === undefined) this.sayChoice(choice);
    return choice.chosen.spell.name;
  }

  private sayChoice(choice: SpellChoice): void {
    const chosen = choice.chosen;
    if (chosen === null) return;
    const key = `${chosen.spell.name}|${choice.why}`;
    if (this.saidChoice === key) return;
    this.saidChoice = key;
    this.saidChoiceRefusal = null;
    const params = {
      spell: chosen.spell.name,
      min: chosen.min,
      max: chosen.max,
      expected: Math.round(chosen.expected),
      perRound: Math.round(chosen.perRound),
      cost: chosen.cost ?? '?'
    };
    const kills = choice.why === 'kills';
    const spell = capitalised(params.spell);
    this.events.notice?.(
      kills
        ? t('automation.spells.choseKills', params)
        : t('automation.spells.choseHardest', params),
      AUTO_CHOOSE,
      {
        topic: 'attack',
        look: 'attack',
        text: kills ? t('pills.attackKills', { spell }) : t('pills.attackHardest', { spell }),
        end: untilFightEnds()
      }
    );
  }

  private sayChoiceRefusal(refusal: SpellChoiceRefusal | null): void {
    if (refusal === null || refusal === 'no-mana') return;
    if (this.saidChoiceRefusal === refusal) return;
    this.saidChoiceRefusal = refusal;
    this.saidChoice = null;
    switch (refusal) {
      case 'no-book':
        this.events.notice?.(t('automation.spells.noBookYet'), AUTO_CHOOSE);
        this.events.needBook?.();
        return;
      case 'empty-book':
        this.events.notice?.(t('automation.spells.emptyBook'), AUTO_CHOOSE);
        return;
      case 'kai':
        this.events.notice?.(t('automation.spells.kai'), AUTO_CHOOSE);
        return;
      case 'no-attack-spells':
        this.events.notice?.(t('automation.spells.noAttackSpells'), AUTO_CHOOSE);
        return;
      case 'all-resisted':
        this.events.notice?.(t('automation.spells.allResisted'), AUTO_CHOOSE);
        return;
      case 'no-effect':
        this.events.notice?.(t('automation.spells.noEffect'), AUTO_CHOOSE);
        return;
      default: {
        const never: never = refusal;
        return never;
      }
    }
  }

  /** The spell the server is repeating, while it is one. */
  private get repeated(): Extract<Action, { kind: 'spell' }> | null {
    return this.repeating?.kind === 'spell' ? this.repeating : null;
  }

  /**
   * `Your spell has no effect on <name>.` — immunity (`Player.cs:5919`). The
   * sentence never names the spell: it is about the one cast still owed an
   * answer, else the one the server is repeating. With two owed, the
   * player's and this module's, it is either's (todo 131), so both are ruled
   * out for this fight, said, and neither is kept. Said once per spell per
   * target, because what the client does next is a decision a person should
   * be able to read back. A single-target spell is kept for the realm against
   * the monster the sentence names (`keep`), and only then: `… against this
   * monster!` is a guard that moved in to protect the target
   * (`Player.cs:6195`), and `… in this room!` the room.
   */
  private noteIneffective(monster: string | null): void {
    const owed = this.inFlight.unanswered(Date.now());
    this.inFlight.clear();
    const either = new Map(owed.map((each) => [this.keyOf(each.spell), each.spell]));
    if (either.size > 1) {
      for (const key of either.keys()) this.ineffective.add(key);
      this.events.notice?.(
        t('automation.combat.spellNoEffectEither', { spells: [...either.values()].join(' and ') }),
        'attack-spell'
      );
      return;
    }
    const cast = owed[0] ?? this.repeated;
    if (cast === undefined || cast === null || this.ineffective.has(this.keyOf(cast.spell))) return;
    this.ineffective.add(this.keyOf(cast.spell));
    if (!cast.area && monster !== null) this.keep(cast.spell, monster);
    // The next step still open to this fight (`usable`, as `wanted` asks it); none for a spell outside the chain.
    const chain = attackChain(this.spells);
    const at = chain.findIndex((step) => this.keyOf(step.spell) === this.keyOf(cast.spell));
    const fallback =
      chain
        .slice(at + 1)
        .find((step) => at !== -1 && this.usable(step.spell.trim(), step.casts))
        ?.spell.trim() ?? '';
    if (cast.area) {
      this.events.notice?.(
        t('automation.combat.spellIneffectiveArea', { spell: cast.spell }),
        'room-spell'
      );
    } else if (
      this.drain.draining &&
      (this.drain.isDrain(cast.spell) || this.keyOf(this.spells.drain) === this.keyOf(cast.spell))
    ) {
      this.events.notice?.(
        t('automation.combat.drainIneffective', { spell: cast.spell }),
        'drain-standin'
      );
    } else if (
      fallback.length > 0 &&
      fallback !== cast.spell &&
      !this.ineffective.has(this.keyOf(fallback))
    ) {
      this.events.notice?.(
        t('automation.combat.spellIneffective', { spell: cast.spell, fallback }),
        'attack-spell'
      );
    } else {
      this.events.notice?.(
        t('automation.combat.spellIneffectiveNoFallback', { spell: cast.spell }),
        'attack-spell'
      );
    }
  }

  /**
   * The server said a single-target spell has no effect on `monster`: kept
   * for the realm under the spell's name (`nameOf`), so no later fight casts
   * it at one, and said the first time. An area spell is not kept: one
   * monster it cannot touch says nothing about the rest of a room. A name
   * the realm cannot settle is kept for this fight only, and said.
   */
  private keep(spell: string, monster: string): void {
    const name = this.nameOf(spell, this.book);
    if (name === null) {
      this.events.notice?.(t('automation.combat.spellNoEffectUnkept', { spell, target: monster }));
      return;
    }
    if (this.realmLore.hasNoEffect(name, monster)) return;
    this.realmLore.observeNoEffect(name, monster, Date.now());
    this.events.notice?.(t('automation.combat.spellNoEffectKept', { spell, target: monster }));
  }

  /**
   * A cast of `spell` landed on `monster`: a kept no-effect for the two was
   * a misread, and is forgotten and said. Only the player's own cast can
   * show it, since nothing here casts a kept spell at that monster, so any
   * spell the line names is read (`noteHit`), not only one waited on.
   */
  private landed(spell: string, monster: string | undefined): void {
    const name = this.nameOf(spell, this.book);
    if (monster === undefined || name === null || !this.realmLore.hasNoEffect(name, monster))
      return;
    this.realmLore.forgetNoEffect(name, monster);
    this.events.notice?.(t('automation.combat.spellNoEffectForgotten', { spell, target: monster }));
  }

  /**
   * A cast the server confirmed in the `You cast X on Y` frame, counted
   * against the spell it is repeating and no other: a heal confirmed in the
   * same round is a different spell. A fizzle confirms nothing.
   */
  private noteCast(block: Block, state: CharacterState | null): void {
    if (block.groups['caster'] !== 'You' || castAnnounced(block)) return;
    const book = state?.spellbook ?? null;
    const said = (block.groups['spell'] ?? '').trim().toLowerCase();
    if (state !== null) this.precast.confirmed(said, state);
    this.landed(said, block.groups['target']);
    if (this.noteInstant(said, book)) return;
    const cast = this.repeated;
    if (cast === null || !spellingsOf(cast.spell, book, this.realmSpell).includes(said)) return;
    this.count(cast.spell);
  }

  /**
   * A single-target cast that landed prints as a blow — `You cast harm at
   * tall kobold thief for 15 damage!` — once per cast the server repeats,
   * two a round where the energy allows. Each is one of the cap's casts.
   * A room spell is counted once a cast off its landing that names no caster
   * (`UnnamedCasts`), so a blow that names one is not counted again here.
   */
  private noteHit(block: Block, book: CharacterState['spellbook']): void {
    if (block.groups['attacker'] !== 'You') return;
    const names = (spell: string): string | undefined =>
      castNamed(block.groups['line'], spellingsOf(spell, book, this.realmSpell));
    const awaited = this.awaiting === null ? undefined : names(this.awaiting.spell);
    const struck = awaited ?? (this.repeated === null ? undefined : names(this.repeated.spell));
    // Whoever cast it: the player's `harm grave` landing is what clears a misread (todo 131).
    const owed = this.inFlight.unanswered(Date.now()).map((cast) => cast.spell);
    const named =
      struck ??
      [...(book ?? []).map((spell) => spell.name), ...owed]
        .map(names)
        .find((name) => name !== undefined);
    if (named !== undefined) this.landed(named, block.groups['target']);
    if (awaited !== undefined && this.noteInstant(awaited, book)) return;
    const cast = this.repeated;
    if (cast === null || cast.area) return;
    if (names(cast.spell) !== undefined) this.count(cast.spell);
  }

  private count(spell: string, area = false): void {
    const key = this.keyOf(spell);
    const counted = area ? this.roomCasts : this.casts;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
}
