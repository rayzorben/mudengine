/**
 * Whether poison or disease is about to put this character on the ground:
 * the wire states one of them, health last moved down with no monster near,
 * and what is left is no more than `tuning.session.sickHangUpFalls` falls of
 * that size. `Safety` reads it where low health looks for something that
 * hurts, as it reads a room that hurts every tick. Rayzor stood in the temple
 * poisoned, 37 to 25 to 13 to -4, and the hang-up was refused because no
 * monster was there (MajorBBS, 2026-12-27 18:45:29). An unstated condition is
 * never counted, a fall beside a monster is the monster's, and a small tick
 * a rest outruns hangs nothing up. See `mudengine-automation` ›
 * `parts/safety.md`.
 */
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';

/** Poison or disease the wire has stated. */
function sick(state: CharacterState): boolean {
  return state.afflictions.poisoned === 'yes' || state.afflictions.diseased === 'yes';
}

export class SickHarm {
  /** Health as last read while sick, or null while not sick or unread. */
  private last: number | null = null;
  /** What health last fell by, sick and with no monster near; 0 once it rose or a monster came. */
  private fall = 0;

  reset(): void {
    this.last = null;
    this.fall = 0;
  }

  /** Each prompt's health; `beside` is a monster near, whose blows are not the sickness. */
  note(state: CharacterState, beside: boolean): void {
    const { hp } = state.vitals;
    if (!sick(state) || hp === null) {
      this.reset();
      return;
    }
    if (beside) this.fall = 0;
    else if (this.last !== null && hp !== this.last) this.fall = Math.max(0, this.last - hp);
    this.last = hp;
  }

  /** Whether the sickness, still stated, leaves no more health than a few falls like its last. */
  taking(state: CharacterState): boolean {
    const { hp } = state.vitals;
    if (this.fall === 0 || hp === null || !sick(state)) return false;
    return hp <= this.fall * tuning().session.sickHangUpFalls;
  }
}
