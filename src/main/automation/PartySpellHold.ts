/**
 * A party-wide spell held beside a boss petrified for this character. The
 * server refuses one there with the attack's own line (`You cannot engage the
 * ... again so soon!`) and spends nothing, so the same cast earns the same
 * line until the character is in another room (the realm's handoff to client
 * developers, section 3.3). Said once a room, through whichever word its owner
 * records a refusal with. `Blessings` and `AutoInvoke` ask; a heal is
 * `AutoHeal`'s own, since the server refuses that one in other words.
 */
import { petrifiedHere, type CharacterState } from '../../shared/character';
import { spellTargeting } from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';

export class PartySpellHold {
  /** The arrival (`Room.arrival`) it was last said at. */
  private saidAt: number | null = null;

  constructor(private readonly say: (spell: string) => void) {}

  holds(state: CharacterState, spell: WorldSpell | null | undefined, name: string): boolean {
    if (!petrifiedHere(state) || spellTargeting(spell?.targets) !== 'party') return false;
    if (this.saidAt !== state.room.arrival) this.say(name);
    this.saidAt = state.room.arrival;
    return true;
  }

  reset(): void {
    this.saidAt = null;
  }
}
