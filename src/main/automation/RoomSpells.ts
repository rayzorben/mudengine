/**
 * Which room spell a crowded round is cast with, and the debuff cast first
 * (todo 55). With *Auto Choose Best Spell* on, the book's room spells follow
 * `areaAttack` by damage per mana (`rankRoomSpells`), so the next takes over
 * when the first is capped, refused or unpaid; and a debuff that lowers the
 * room's `M.R.` by more than the round it costs is cast once a fight ahead of
 * the room spell (`chooseDebuff`). `AttackSpells` asks and casts. The rules:
 * `mudengine-automation` › `parts/combat.md` › *The room spell*.
 */
import { t } from '../app/i18n';
import {
  canBeFought,
  healthLeft,
  standingOf,
  type CharacterState,
  type RoomOccupant
} from '../../shared/character';
import type { SpellsConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { attacksFirst, type MobRule } from '../../shared/mobRules';
import { untilFightEnds } from '../../shared/pills';
import { capitalised } from '../../shared/values';
import type { ProwessClass } from '../../shared/prowess';
import type { RealmFamily } from '../../shared/realm';
import {
  cheapestRoomKill,
  chooseDebuff,
  rankRoomSpells,
  type DebuffChoice,
  type RoomCaster
} from './roomSpellRanks';
import type { SpellTarget as ChoiceTarget } from '../../shared/spellchoice';
import { resolveSpell, spellCost } from '../../shared/spellcraft';
import { prowessSheetOf } from '../../shared/verdict';
import { mobKey, type WorldSpell } from '../../shared/world';
import type { SpellTarget } from './AttackSpells';

/**
 * The monsters a room spell is cast for: every one the attack choice would
 * take on here (`taken`, so `engage` and a row's band and *Not Hostile* decide
 * as they do for the target), every one that attacks first and so joins, and
 * every one swinging now. Six green tortoises Cretin's own row named counted
 * as one, the realm saying they wait to be attacked (the user, 2026-12-15).
 */
export function roomCrowd(
  state: CharacterState,
  rules: readonly MobRule[],
  taken: readonly RoomOccupant[]
): RoomOccupant[] {
  const standing = standingOf(state);
  return state.room.occupants.filter(
    (who) =>
      canBeFought(who) &&
      (taken.includes(who) ||
        attacksFirst(who, standing, rules) === true ||
        state.combat.attackers.some((name) => mobKey(name) === mobKey(who.name)))
  );
}

export class RoomSpells {
  /** Debuffs cast this fight, by the book's spelling: one cast a fight (`Spell.cs:1046`). */
  private readonly debuffed = new Set<string>();
  /** The debuff proposed and not yet sent. */
  private pending: string | null = null;
  /** The take-over last said, so it is said on change only. */
  private saidTakeover: string | null = null;
  /** The cheaper finishing spell last said, so it is said on change only. */
  private saidFinish: string | null = null;

  constructor(
    private spells: Pick<SpellsConfig, 'autoChoose' | 'killConfidence'>,
    private readonly notice: NoticeSink,
    private readonly realmSpell: (name: string) => WorldSpell | null,
    private readonly realmClass: () => ProwessClass & { family: RealmFamily | null }
  ) {}

  configure(spells: Pick<SpellsConfig, 'autoChoose' | 'killConfidence'>): void {
    this.spells = spells;
  }

  /** A new connection. */
  reset(): void {
    this.fightEnded();
    this.saidTakeover = null;
    this.saidFinish = null;
  }

  fightEnded(): void {
    this.debuffed.clear();
    this.pending = null;
  }

  /** A command went: the debuff proposed is now cast this fight. */
  sent(spell: string): void {
    if (this.pending !== null && this.pending === spell) this.debuffed.add(spell);
    this.pending = null;
  }

  /**
   * The room spells to try in order: `typed` first, then, with *Auto Choose
   * Best Spell* on, the book's by damage per mana. Blank `typed` and the
   * setting off is none. Ahead of them all goes a cheaper room spell whose one
   * cast leaves no monster standing at `killConfidence` (`cheapestRoomKill`):
   * Cretin's mana storm after a spirit horde has hurt the bats (the user,
   * 2026-12-15). `crowd` is `roomCrowd`.
   */
  candidates(
    state: CharacterState,
    typed: string,
    crowd: readonly RoomOccupant[],
    target: SpellTarget
  ): string[] {
    const first = typed.length > 0 ? [typed] : [];
    const caster = this.casterOf(state);
    if (!this.spells.autoChoose || caster === null) return first;
    // The book's spelling, so a short `areaAttack` (`fbal`) is not ranked a second time.
    const excluded = new Set(first.map((spell) => bookName(spell, state)));
    const monsters = monstersOf(state, crowd, target);
    const ranked = [
      ...first,
      ...rankRoomSpells(caster, monsters, excluded).map((c) => c.spell.name)
    ];
    const finish = this.cheaperFinish(state, caster, monsters, ranked[0]);
    if (finish === null) return ranked;
    return [finish, ...ranked.filter((spell) => bookName(spell, state) !== finish)];
  }

  /**
   * The cheapest room spell that finishes the fight at `killConfidence`, where
   * it costs less than `first`, which would be cast otherwise; said on change.
   */
  private cheaperFinish(
    state: CharacterState,
    caster: RoomCaster,
    monsters: ChoiceTarget[],
    first: string | undefined
  ): string | null {
    if (first === undefined) return null;
    const firstCost = spellCost(resolveSpell(first, state.spellbook, this.realmSpell));
    const kill = cheapestRoomKill(caster, monsters, this.spells.killConfidence, new Set());
    if (kill === null || firstCost === null || kill.cost >= firstCost) {
      this.saidFinish = null;
      return null;
    }
    const spell = kill.spell.name;
    const key = `${spell}\u0000${bookName(first, state)}`;
    if (key !== this.saidFinish) {
      this.saidFinish = key;
      const chance = Math.round(kill.chance * 100);
      this.notice(
        t('automation.spells.roomFinish', {
          spell,
          first: bookName(first, state),
          chance,
          cost: kill.cost,
          firstCost
        }),
        'room-spell',
        {
          topic: 'room-spell',
          look: 'attack',
          text: t('pills.roomFinish', { spell: capitalised(spell), chance }),
          end: untilFightEnds()
        }
      );
    }
    return spell;
  }

  /** Says which room spell took over from the first, once per change. */
  tookOver(state: CharacterState, typed: string, spell: string): void {
    const first = bookName(typed, state);
    const key = `${first}\u0000${spell}`;
    if (first === bookName(spell, state)) {
      // The first is back, so a later take-over is a change again.
      this.saidTakeover = null;
      return;
    }
    if (this.saidTakeover === key) return;
    this.saidTakeover = key;
    this.notice(t('automation.spells.roomTakeover', { first, spell }), 'room-spell');
  }

  /**
   * The debuff to cast before `room` this round, or null: *Auto Choose Best
   * Spell* on, none cast yet this fight, and `chooseDebuff` says it pays.
   * `allowed` is the caller's caps, refusals and pool.
   */
  debuffFirst(
    state: CharacterState,
    room: string,
    crowd: readonly RoomOccupant[],
    target: SpellTarget,
    allowed: (spell: string) => boolean
  ): DebuffChoice | null {
    if (!this.spells.autoChoose || this.debuffed.size > 0) return null;
    const caster = this.casterOf(state);
    const found = resolveSpell(room, state.spellbook, this.realmSpell);
    const realm = found.realm ?? (found.known === null ? null : this.realmSpell(found.known.name));
    if (caster === null || realm === null) return null;
    const excluded = new Set(caster.book.filter((s) => !allowed(s.name)).map((s) => s.name));
    const choice = chooseDebuff({
      caster,
      room: { realm, cost: spellCost(found) },
      monsters: monstersOf(state, crowd, target),
      excluded
    });
    if (choice === null) return null;
    if (this.pending === choice.spell.name) return choice;
    this.pending = choice.spell.name;
    const said = {
      spell: choice.spell.name,
      room: bookName(room, state),
      gain: Math.round(choice.gain)
    };
    this.notice(
      choice.area
        ? t('automation.spells.debuffFirst', said)
        : t('automation.spells.debuffFirstAt', { ...said, target: target.name }),
      'room-debuff-first'
    );
    return choice;
  }

  private casterOf(state: CharacterState): RoomCaster | null {
    if (state.spellbook === null) return null;
    const { combat, magery, crits, rounds, family } = this.realmClass();
    return {
      book: state.spellbook,
      realm: this.realmSpell,
      level: state.progress.level,
      sheet: prowessSheetOf(state, { combat, magery, crits, rounds }),
      family
    };
  }
}

/**
 * The monsters a room spell lands on that count: the target first, then every
 * other in `crowd` (`roomCrowd`), each with what the realm says of it.
 */
function monstersOf(
  state: CharacterState,
  crowd: readonly RoomOccupant[],
  target: SpellTarget
): ChoiceTarget[] {
  // The target's own entry is left out once: a room can list several of the same name.
  const own = crowd.findIndex(
    (who) => who.kind === 'mob' && mobKey(who.name) === mobKey(target.name)
  );
  const others = crowd.filter((_, index) => index !== own);
  // The fight's estimate for the name where it has one: a room spell lands on all of them.
  const left = (name: string, fallback: number | null): number | null =>
    healthLeft(state.combat.healthHere[mobKey(name)] ?? null) ?? fallback;
  const of = (entity: SpellTarget['entity'], remaining: number | null): ChoiceTarget => ({
    remaining,
    magicRes: entity?.magicResist ?? null,
    abilities: entity?.abilities,
    nature: entity?.nature
  });
  return [
    of(target.entity, left(target.name, target.remaining)),
    ...others.map((who) => of(who.mob ?? null, left(who.name, who.mob?.hp ?? null)))
  ];
}

/** The book's name for a configured spell, or the word as typed when the book has none. */
function bookName(spell: string, state: CharacterState): string {
  return resolveSpell(spell, state.spellbook).known?.name ?? spell;
}
