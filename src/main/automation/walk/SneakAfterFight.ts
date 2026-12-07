/**
 * A leader's step out of a room just cleared of a fight, held a moment while
 * a member here can sneak (the user, 2026-12-07). `sn` is refused while a
 * monster stands (`SneakCommand.cs:33`), so the member can only ask once the
 * room is clear, and the leader's step moves the member through the exit
 * with it (`Exits.cs:214`). Stepping in the second of the kill, Brakkle came
 * into the next fight in plain sight and swung without a backstab. Held for
 * what is left of `walk.sneakAfterFightMs` from the moment the room cleared,
 * only in that room, never with a monster here. Each hold is said, so the
 * activity log has every one. See `mudengine-automation` ›
 * parts/walking.md › *A leader stands while the party fights here*.
 */
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { fightIsRunning, monstersHere, type CharacterState } from '../../../shared/character';
import { joinNames } from '../../../shared/values';
import type { WalkerEvents } from './ports';

export class SneakAfterFight {
  /** The arrival a fight was last seen in, and when that room cleared (null while it has not). */
  private fought: { arrival: number; clearedAt: number | null } | null = null;
  /** The clearing last said, so a re-asked hold is said once. */
  private saidFor: number | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Every state, walking or not: a lap's next leg starts after the fight it stopped for. */
  noteRoom(state: CharacterState): void {
    const arrival = state.room.arrival;
    if (fightIsRunning(state)) {
      this.fought = { arrival, clearedAt: null };
      return;
    }
    if (this.fought === null) return;
    if (this.fought.arrival !== arrival) this.fought = null;
    else if (this.fought.clearedAt === null && !monstersHere(state))
      this.fought = { arrival, clearedAt: this.now() };
  }

  /** How long the step out of this room waits; 0 for none. */
  holdMs(state: CharacterState, events: Pick<WalkerEvents, 'sneakersHere' | 'notice'>): number {
    const fought = this.fought;
    if (fought === null || fought.clearedAt === null) return 0;
    if (fought.arrival !== state.room.arrival || fightIsRunning(state) || monstersHere(state))
      return 0;
    const left = fought.clearedAt + tuning().walk.sneakAfterFightMs - this.now();
    if (left <= 0) return 0;
    const names = events.sneakersHere?.(state) ?? [];
    if (names.length === 0) return 0;
    if (this.saidFor !== fought.clearedAt) {
      this.saidFor = fought.clearedAt;
      const seconds = (left / 1000).toFixed(1);
      const said = t('automation.walk.sneakAfterFight', { seconds, names: joinNames(names) });
      events.notice?.(said, 'walk-sneak-after-fight');
    }
    return left;
  }
}
