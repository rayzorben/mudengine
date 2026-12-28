/**
 * The timed passage the character is standing in (todo 104): said once going in
 * and once coming out, and how long the party may be waited for there. Carved
 * out of `SessionManager` (todo 700).
 */
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { roomAddress, type PassageRoom } from '../../shared/world';
import { effectSeconds } from '../../shared/menace';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { stopperWorn } from '../world/navigation/passages';
import type { WorldGraph } from '../world/WorldGraph';

export class TimedPassage {
  /** The passage last said, so going in and coming out are each said once. */
  private said: PassageRoom | null = null;

  constructor(
    private readonly world: Pick<WorldGraph, 'spellOver'> | undefined,
    private readonly notice: NoticeSink,
    private readonly realmSpeed: () => number
  ) {}

  /**
   * The passage here, or null: the realm's own reading
   * (`WorldGraph.spellOver`) of the room, never the spell list, which records
   * what the wire confirmed and the dive's *holding breath* is confirmed by
   * nothing readable. None with something worn that stops the spell: nothing
   * is running out, so the character fights and heals there as anywhere.
   */
  over(state: CharacterState): PassageRoom | null {
    const passage = this.at(state);
    return passage !== null && stopperWorn(passage, state.inventory.items) ? null : passage;
  }

  /**
   * How long a leader may stand where the way in landed, waiting for the party:
   * a share (`walk.regroupSpellShare`) of what the spell lasts past the
   * furthest way out, a tick a move. None where the spell states no length;
   * null where no passage is.
   */
  readonly standMs = (state: CharacterState): number | null => {
    const passage = this.over(state);
    if (passage === null) return null;
    const spare = Math.max(0, (passage.ticks ?? 0) - passage.rooms);
    return effectSeconds(spare, this.realmSpeed()) * 1000 * tuning().walk.regroupSpellShare;
  };

  private at(state: CharacterState): PassageRoom | null {
    const here = roomAddress(state.room);
    return here === null ? null : (this.world?.spellOver(here) ?? null);
  }

  /** Says the passage when it changes: entered, left, or stopped by what is worn while still inside. */
  note(state: CharacterState): void {
    const passage = this.over(state);
    if (passage?.spell === this.said?.spell) return;
    if (passage !== null) {
      const { name: spell, out } = passage;
      this.notice(
        out === undefined
          ? t('session.corridor.enteredNoWayOut', { spell })
          : t('session.corridor.entered', { spell, moves: out })
      );
    } else if (this.said !== null) {
      const spell = this.said.name;
      this.notice(
        this.at(state) === null
          ? t('session.corridor.left', { spell })
          : t('session.corridor.stopped', { spell })
      );
    }
    this.said = passage;
  }
}
