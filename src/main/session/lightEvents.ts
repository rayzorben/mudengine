/**
 * What `AutoLight` asks of the session besides its reports: whether an escape
 * or a move is under way, and the realm's spells that hand over a light. Out
 * of `SessionManager`'s constructor, so the session composes it in one call.
 */
import type { LightEvents } from '../automation/AutoLight';
import { castLights, type CastLightWorld } from '../world/castLights';

export function lightEvents(
  world: CastLightWorld | undefined,
  escaping: () => boolean,
  moveInFlight: () => boolean
): Pick<LightEvents, 'escaping' | 'moveInFlight' | 'castLights'> {
  return {
    escaping,
    moveInFlight,
    castLights: () => castLights(world)
  };
}
