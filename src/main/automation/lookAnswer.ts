/**
 * The answer to an `l <direction>` this client sent, read off the state
 * (`CharacterState.peeked`): the one reading `RestAway` and the walk's
 * `LookAhead` share, so a dark room is never taken for an empty one.
 */
import { isBlinding, type CharacterState, type Room } from '../../shared/character';
import type { RouteStep } from '../../shared/world';

/** The room seen, `dark` where the server would not describe it, or null while unanswered. */
export function lookAnswer(
  { peeked }: Pick<CharacterState, 'peeked'>,
  direction: RouteStep['direction'],
  since: number
): Room | 'dark' | null {
  if (peeked === null || peeked.at < since || peeked.direction !== direction) return null;
  return isBlinding(peeked.room.light) ? 'dark' : peeked.room;
}
