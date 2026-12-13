/**
 * What `AutoStealth` asks of the session off the realm: whether resting and
 * hiding undo each other for this character's class. Out of
 * `SessionManager`'s constructor, as `lightEvents` is.
 */
import type { StealthEvents } from '../automation/AutoStealth';
import { restsInTheShadows } from '../../shared/abilities';
import type { CharacterState } from '../../shared/character';
import type { WorldClass } from '../../shared/world';

export function stealthEvents(
  world: { classNamed(name: string): WorldClass | null } | undefined,
  tracker: { readonly current: Pick<CharacterState, 'className'> },
  vocabulary: { readonly family: Parameters<typeof restsInTheShadows>[1] }
): Required<Pick<StealthEvents, 'restsHidden'>> {
  return {
    // Off the realm's class row (Paradigm grants `ShadowHome` to seven
    // classes, MajorMUD none); the family gates GreaterMUD's behaviour.
    restsHidden: () => {
      const row = world?.classNamed(tracker.current.className ?? '');
      return restsInTheShadows(row?.abilities, vocabulary.family);
    }
  };
}
