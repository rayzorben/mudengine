/**
 * The spell cast before the room spell, once a room (`spells.areaPrecast`,
 * MegaMUD's `PreMultAttack`): owed each round until the server confirms a
 * cast of it, and owed again on the next arrival or once this room has no
 * monster left. `AttackSpells` asks and casts. The rules:
 * `mudengine-automation` › `parts/combat.md` › *The room spell*.
 */
import { countMobs } from './RuleEngine';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { SpellsConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { resolveSpell, spellingsOf, spellTargeting } from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';

/** The precast a round owes: the spell as configured, and whether it is cast bare at the room. */
export interface PrecastOwed {
  spell: string;
  area: boolean;
}

export class RoomPrecast {
  /** The arrival (`RoomState.arrival`) the precast is settled on, cast or given up; null owes one. */
  private settledOn: number | null = null;
  /** The arrival the rounds below were sent on. */
  private askedOn: number | null = null;
  /** Rounds the precast was sent on `askedOn` with no cast confirmed. */
  private rounds = 0;

  constructor(
    private spells: Pick<SpellsConfig, 'areaPrecast'>,
    private readonly notice: NoticeSink,
    private readonly realmSpell: (name: string) => WorldSpell | null
  ) {}

  configure(spells: Pick<SpellsConfig, 'areaPrecast'>): void {
    this.spells = spells;
  }

  /** A new connection. */
  reset(): void {
    this.settledOn = null;
    this.askedOn = null;
    this.rounds = 0;
  }

  /** The room as each state has it: another arrival, or no monster left here, owes the cast again. */
  observe(state: CharacterState): void {
    const here = this.settledOn ?? this.askedOn;
    if (here === null) return;
    if (state.room.arrival !== here || countMobs(state.room.occupants) === 0) this.reset();
  }

  /** The server confirmed this character's cast of `said`, whoever sent it: a fizzle confirms nothing. */
  confirmed(said: string, state: CharacterState): void {
    const spell = this.spells.areaPrecast.trim();
    if (spell.length === 0) return;
    if (!spellingsOf(spell, state.spellbook, this.realmSpell).includes(said)) return;
    this.settledOn = state.room.arrival;
  }

  /**
   * The precast, while this room is still owed one, or null. Cast bare unless
   * the realm says the spell is aimed at one monster.
   */
  owed(state: CharacterState): PrecastOwed | null {
    const spell = this.spells.areaPrecast.trim();
    this.observe(state);
    if (spell.length === 0 || this.settledOn !== null) return null;
    const row = resolveSpell(spell, state.spellbook, this.realmSpell).realm;
    return { spell, area: spellTargeting(row?.targets) !== 'enemy' };
  }

  /**
   * Whether the room is past `tuning.combat.precastRounds` sends with no cast
   * confirmed: then it is settled without the precast, said once, since a
   * confirmation the client cannot read would hold the room spell back for
   * as long as the monsters stood. A query that only asks counts nothing.
   */
  spent(state: CharacterState, spell: string): boolean {
    const limit = tuning().combat.precastRounds;
    if (this.askedOn !== state.room.arrival || this.rounds < limit) return false;
    this.settledOn = state.room.arrival;
    this.notice(t('automation.spells.precastGaveUp', { spell, rounds: limit }), 'room-precast');
    return true;
  }

  /** The precast left ahead of `room` on `arrival`: one more round, said on the first. */
  sent(arrival: number, spell: string, room: string): void {
    if (this.askedOn !== arrival) this.rounds = 0;
    this.askedOn = arrival;
    if (this.rounds === 0)
      this.notice(t('automation.spells.precastFirst', { spell, room }), 'room-precast');
    this.rounds += 1;
  }
}
