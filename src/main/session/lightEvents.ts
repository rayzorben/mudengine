/**
 * What `AutoLight` asks of the session besides its reports: whether an escape
 * or a move is under way, and the realm's spells that hand over a light. Out
 * of `SessionManager`'s constructor, so the session composes it in one call.
 * The same spells for `@light`'s giver (`lightRemoteEvents`).
 */
import type { LightEvents } from '../automation/AutoLight';
import type { RemoteEvents } from '../automation/Remotes';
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

/** `world` is read at the call, as `Remotes` reads the realm's quests. */
export function lightRemoteEvents(
  world: () => CastLightWorld | undefined
): Required<Pick<RemoteEvents, 'castLights'>> {
  return { castLights: () => castLights(world()) };
}
