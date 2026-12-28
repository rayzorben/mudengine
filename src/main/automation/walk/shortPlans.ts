/**
 * The walk's planner for a walk that stops before a room (`Route.stopsBefore`):
 * every way planned to that room, or to the room the walk ends in, is cut in
 * the room before it, whichever unit asked. A walk is planned to the room
 * itself while a random landing is ahead of it (`shared/stopShort.ts`), and a
 * way round to the room before may come through it. A way anywhere else (a
 * lever's room, a monster waited for) is left whole.
 */
import type { WalkBound } from '../../../shared/walk';
import type { RoomId, Route } from '../../../shared/world';
import { stoppedAs } from '../../../shared/stopShort';
import type { WalkerEvents } from './ports';

type Planner = Pick<WalkerEvents, 'replan' | 'routeBetween' | 'fetchAgain'>;

/** `events` with the ways of the walk `bound` says cut, read at each ask; one the session lacks stays absent. */
export function shortPlans(events: WalkerEvents, bound: () => WalkBound | null): WalkerEvents {
  const cut = <Way extends Route | string>(way: Way, to: RoomId): Route | Way => {
    const walk = bound();
    if (typeof way === 'string' || walk === null) return way;
    return to === walk.to || to === walk.stopsBefore ? stoppedAs(way, walk.stopsBefore) : way;
  };
  const { replan, routeBetween, fetchAgain } = events;
  const planner: Planner = {
    ...(replan && { replan: (to, kind, without) => cut(replan(to, kind, without), to) }),
    ...(routeBetween && {
      routeBetween: (from, to, kind) => cut(routeBetween(from, to, kind), to)
    }),
    ...(fetchAgain && {
      fetchAgain: (items, to, kind) => fetchAgain(items, to, kind, bound()?.stopsBefore)
    })
  };
  return { ...events, ...planner };
}
