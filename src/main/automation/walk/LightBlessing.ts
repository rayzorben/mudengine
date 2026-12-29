/**
 * The step held while a blessing that gives light is about to be cast, where
 * this room or the next is too dark to read (the user, 2026-12-29). The Cross
 * of Vengeance (light 200) ran out as Festus killed a roper; the heal took the
 * round's cast and the swap for the cross waited for the off-round, and the
 * lap walked seven dark rooms meanwhile. Bounded by
 * `tuning.walk.blessLightWaitMs`, started again after a fight, and given up
 * until the blessing is no longer due. See `mudengine-automation` ›
 * parts/walking.md › *A walk waits for a blessing that gives light*.
 */
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { lightWhileUp } from '../../../shared/castLight';
import { fightIsRunning, isBlinding, type CharacterState } from '../../../shared/character';
import { canSeeAt, needsLightAt, pastLighting } from '../../../shared/light';
import { keepsMoving } from '../../../shared/stillness';
import type { RouteStep } from '../../../shared/world';
import type { WalkerEvents } from './ports';

type LightBlessingEvents = Pick<WalkerEvents, 'blessingsDue' | 'escaping' | 'roomHurts' | 'notice'>;

export class LightBlessing {
  /** When this wait began, or null while the step does not wait. */
  private since: number | null = null;
  /** The wait ran out with the blessing still down: nothing waits for it until it is not due. */
  private gaveUp = false;

  constructor(
    private readonly events: LightBlessingEvents,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** A new walk waits its own time; what was given up stays given up. */
  begin(): void {
    this.since = null;
  }

  /** Every state, walking or not: a fight stops the cast, so the wait starts afresh after it. */
  noteRoom(state: CharacterState): void {
    if (fightIsRunning(state)) this.since = null;
  }

  reset(): void {
    this.since = null;
    this.gaveUp = false;
  }

  /** Whether the step waits. */
  waits(state: CharacterState, step: RouteStep | undefined): boolean {
    if (fightIsRunning(state) || state.afflictions.blind === 'yes' || keepsMoving(state))
      return false;
    if (this.events.escaping?.() === true || (this.events.roomHurts?.(state) ?? null) !== null)
      return false;
    const lights = (this.events.blessingsDue?.(state) ?? []).filter((due) => lightWhileUp(due) > 0);
    if (lights.length === 0) {
      this.reset();
      return false;
    }
    if (this.gaveUp) return false;
    const spell = lights.find((due) => lightsTheWay(lightWhileUp(due), state, step));
    if (spell === undefined) {
      this.since = null;
      return false;
    }
    if (this.since === null) {
      this.since = this.now();
      this.events.notice?.(
        t('automation.walk.blessLightHolding', { spell: spell.name }),
        'walk-light-blessing'
      );
    }
    if (this.now() - this.since < tuning().walk.blessLightWaitMs) return true;
    this.since = null;
    this.gaveUp = true;
    this.events.notice?.(
      t('automation.walk.blessLightGivenUp', { spell: spell.name }),
      'walk-light-blessing'
    );
    return false;
  }
}

/** Whether this room or the step's is dark to this character and `light` more would show it. */
function lightsTheWay(light: number, state: CharacterState, step: RouteStep | undefined): boolean {
  const sight = state.sight?.total ?? 0;
  const shows = (level: number): boolean =>
    !pastLighting(level, tuning().light.ignoreDarkerThan) && canSeeAt(level + sight + light);
  const wanted = (level: number | undefined): boolean =>
    level !== undefined && needsLightAt(level, sight) && shows(level);
  const here = state.room.lightLevel;
  // The server's own word where the realm records no level for the room.
  if (here === undefined && isBlinding(state.room.light)) return true;
  return wanted(here) || wanted(step?.light);
}
